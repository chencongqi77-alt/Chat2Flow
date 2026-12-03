"""Serve the original Deal_survey jobs protocol and Chat2Flow health checks."""
from contextlib import asynccontextmanager
from importlib.metadata import version
from hmac import compare_digest
import re
import os
import json
from pathlib import Path
from threading import Thread
from typing import Annotated
from urllib.parse import urlsplit

from deal_survey.prepare import prepare
from deal_survey.server import RequestError, SurveyHTTPServer, WEB_ROOT
from fastapi import FastAPI, Request
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from fastapi.responses import JSONResponse, StreamingResponse
import httpx

from catalog_jobs import WorkbenchStore, configured_parser, load_papers
from evolution_jobs import EvolutionSnapshotJobs
from exploration import analyze_figure, document_manifest, file_digest
from online import OnlineError, translate_excerpt
from reader_outline import reading_outline
from reading_citations import reading_citations
from reading_chat import chat, ChatRequest
from architecture_reading import architecture_reading
from research_evolution import research_evolution
from survey_map_jobs import SurveyMapJobs
from workbench_classification import (
    WorkbenchClassification,
    WorkbenchGuideRequest,
    WorkbenchMetadataRequest,
    classify_workbench,
    propose_workbench_plans,
    write_workbench_guide,
)


@asynccontextmanager
async def lifespan(app):
    workspace = Path(os.environ.get("DATA_DIR", "/data")) / "workspace"
    evolution_views = EvolutionSnapshotJobs()
    survey_maps = SurveyMapJobs(on_ready=evolution_views.ensure)
    try:
        store = WorkbenchStore(workspace, load_papers(), ensure_survey_map=survey_maps.ensure)
        app.state.store = store
        app.state.survey_maps = survey_maps
        app.state.evolution_views = evolution_views
        try:
            server = SurveyHTTPServer(("127.0.0.1", 0), store, WEB_ROOT)
        except BaseException:
            store.close()
            raise
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{server.server_port}",
                                         trust_env=False, timeout=90) as app.state.workbench:
                yield
        finally:
            server.shutdown()
            server.server_close()
            worker.join()
    finally:
        try:
            survey_maps.close()
        finally:
            evolution_views.close()


app = FastAPI(title="Chat2Flow Survey Reader", docs_url=None, redoc_url=None, lifespan=lifespan)


@app.middleware("http")
async def internal_worker(request, call_next):
    token = os.environ.get("JAVACAM_WORKER_TOKEN", "")
    if request.url.path != "/health" and (not token or not compare_digest(
            request.headers.get("x-javacam-worker", "").encode(), token.encode())):
        return JSONResponse({"error": "请通过 Chat2Flow 工作台访问"}, status_code=403)
    return await call_next(request)


@app.post("/internal/uploads/{job_id}")
def submit_upload(job_id: str, request: Request):
    require_local_access(request)
    if not re.fullmatch("[0-9a-f]{32}", job_id):
        raise RequestError(400, "无效的任务编号")
    store = request.app.state.store
    with store.guard:
        if job_id not in store.jobs:
            folder = store.root / job_id
            if not (folder / "job.json").is_file():
                raise RequestError(404, "未找到上传原件")
            job = json.loads((folder / "job.json").read_text())
            if job.get("id") != job_id or not job.get("document_version") or not (folder / "source.pdf").is_file():
                raise RequestError(409, "文档与任务记录不匹配")
            store.jobs[job_id] = job
        job = store.get(job_id)
        # A worker that started after the Java upload will already have discovered
        # its manifest. JobStore marks interrupted jobs failed on startup. Only
        # automatically submit a Java upload that the worker never accepted.
        if job.get("document_version") and not job.get("worker_accepted") and not job["has_reader"]:
            store._save(job_id, worker_accepted=True, status="queued", stage="queued", message="已加入解析队列")
            store.queue.put((job_id, "parse"))
        return store.get(job_id)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "up", "service": "kesearch", "version": version("deal-survey"), "module": prepare.__module__,
            "parser": configured_parser()}


class PaperRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    paper_id: str = Field(min_length=1, max_length=512)


class TranslationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=3000)]


@app.exception_handler(RequestError)
async def request_error(request, exc):
    return JSONResponse({"error": str(exc)}, status_code=exc.status, headers={"Cache-Control": "no-store"})


def require_local_access(request):
    host = request.headers.get("host", "")
    origin = request.headers.get("origin")
    if urlsplit("//" + host).hostname not in {"localhost", "127.0.0.1", "::1"} or (
            origin and origin != "http://" + host):
        raise RequestError(403, "请从本地工作台访问")


@app.post("/internal/personal-workbenches/plans")
def propose_workbench(body: WorkbenchMetadataRequest, request: Request):
    require_local_access(request)
    return JSONResponse(propose_workbench_plans(body), headers={"Cache-Control": "no-store"})


@app.post("/internal/personal-workbenches/classify")
def organize_workbench(body: WorkbenchClassification, request: Request):
    require_local_access(request)
    return JSONResponse(classify_workbench(body), headers={"Cache-Control": "no-store"})


@app.post("/internal/personal-workbenches/guide")
def guide_workbench(body: WorkbenchGuideRequest, request: Request):
    require_local_access(request)
    return JSONResponse(write_workbench_guide(body), headers={"Cache-Control": "no-store"})


@app.post("/api/papers/read")
def open_paper(paper: PaperRequest, request: Request):
    require_local_access(request)
    job = request.app.state.store.open_paper(paper.paper_id)
    return JSONResponse(job, status_code=202 if job["status"] in {"queued", "running"} else 200,
                        headers={"Cache-Control": "no-store"})


@app.post("/api/jobs/{job_id}/summary")
def summarize(job_id: str, request: Request):
    require_local_access(request)
    job = request.app.state.store.summarize(job_id)
    return JSONResponse(job, status_code=202 if job["status"] in {"queued", "running"} else 200,
                        headers={"Cache-Control": "no-store"})


@app.post("/api/jobs/{job_id}/translation")
def translate(job_id: str, body: TranslationRequest, request: Request):
    require_local_access(request)
    request.app.state.store.get(job_id)
    try:
        text = translate_excerpt(body.text)
    except OnlineError as error:
        raise RequestError(503, str(error)) from None
    return JSONResponse({"text": text}, headers={"Cache-Control": "no-store"})


def ready_folder(request, job_id):
    require_local_access(request)
    store = request.app.state.store
    if not store.get(job_id)["has_reader"]:
        raise RequestError(409, "请等待综述解析完成。")
    return store.root / job_id


@app.get("/api/jobs/{job_id}")
def reading_job(job_id: str, request: Request):
    require_local_access(request)
    job = request.app.state.store.read_job(job_id)
    return JSONResponse(job, headers={"Cache-Control": "no-store"})


@app.get("/api/jobs/{job_id}/outline")
def outline(job_id: str, request: Request):
    return JSONResponse(reading_outline(ready_folder(request, job_id)), headers={"Cache-Control": "no-store"})



@app.get("/api/jobs/{job_id}/exploration")
def exploration(job_id: str, request: Request):
    return document_manifest(ready_folder(request, job_id))


@app.get("/api/jobs/{job_id}/research-evolution")
def evolution(job_id: str, request: Request, classify: bool = True):
    folder = ready_folder(request, job_id)
    result = research_evolution(folder, public_catalogue=classify and request.app.state.store.is_public_catalogue(job_id))
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


def versioned_folder(request, job_id, document_version):
    folder = ready_folder(request, job_id)
    pdf = folder / "source.pdf"
    if not pdf.is_file() or file_digest(pdf) != document_version:
        raise RequestError(409, "综述原件已更新，请重新提交。")
    pack = folder / "reading/survey.json"
    if pack.is_file():
        try:
            pack_version = json.loads(pack.read_text()).get("source", {}).get("source_sha256")
        except (ValueError, AttributeError, OSError):
            raise RequestError(409, "无法读取精读包，请重新解析。") from None
        if pack_version and pack_version != document_version:
            raise RequestError(409, "精读包与当前 PDF 版本不一致，请重新解析。")
    return folder


@app.post("/internal/jobs/{job_id}/chat")
def chat_turn(job_id: str, body: ChatRequest, request: Request):
    folder = versioned_folder(request, job_id, body.documentVersion)
    answer = chat(folder, body)
    pdf = folder / "source.pdf"
    if not pdf.is_file() or file_digest(pdf) != body.documentVersion:
        raise RequestError(409, "综述原件已更新，请重新提交。")
    return JSONResponse({**answer, "documentVersion": body.documentVersion}, headers={"Cache-Control": "no-store"})


@app.api_route("/api/jobs/{job_id}/survey-map", methods=["GET", "POST"])
def survey_map(job_id: str, request: Request):
    folder = ready_folder(request, job_id)
    result = request.app.state.survey_maps.view(folder, start=request.method == "POST")
    if result["status"] == "ready":
        request.app.state.evolution_views.ensure(folder, result)
    return JSONResponse(result, status_code=202 if result["status"] == "building" else 200,
                        headers={"Cache-Control": "no-store"})


@app.post("/api/jobs/{job_id}/architecture-reading")
def architecture(job_id: str, request: Request, concept: str | None = None, paper: str | None = None):
    folder = ready_folder(request, job_id)
    survey = request.app.state.survey_maps.view(folder)
    return JSONResponse(architecture_reading(folder, survey, concept, paper), headers={"Cache-Control": "no-store"})


@app.api_route("/api/jobs/{job_id}/evolution-notes", methods=["GET", "POST"])
def evolution_notes(job_id: str, request: Request):
    folder = ready_folder(request, job_id)
    retry = request.method == "POST"
    survey = request.app.state.survey_maps.view(folder, start=retry)
    result = request.app.state.evolution_views.view(folder, survey, retry=retry)
    return JSONResponse(result, status_code=202 if result["status"] == "building" else 200,
                        headers={"Cache-Control": "no-store"})


@app.get("/api/jobs/{job_id}/reading-citations")
def citations(job_id: str, request: Request):
    folder = ready_folder(request, job_id)
    request.app.state.store.read_job(job_id)
    return JSONResponse(reading_citations(folder))


@app.get("/internal/jobs/{job_id}/figures/{figure_id}")
def figure_input(job_id: str, figure_id: str, request: Request):
    manifest = document_manifest(ready_folder(request, job_id))
    figure = next((item for item in manifest["figures"] if item["id"] == figure_id), None)
    if not figure:
        raise RequestError(404, "找不到这幅图表。")
    return {key: manifest[key] for key in ("documentVersion", "parserVersion", "modelConfigured")} | {"figure": figure}


@app.post("/internal/jobs/{job_id}/figures/{figure_id}")
def figure_analysis(job_id: str, figure_id: str, documentVersion: str, parserVersion: str, request: Request):
    return analyze_figure(ready_folder(request, job_id), figure_id, documentVersion, parserVersion)


@app.get("/api/jobs")
@app.api_route("/api/jobs/{path:path}", methods=["GET", "POST"])
async def jobs(request: Request):
    require_local_access(request)
    uri = request.scope["raw_path"].decode("ascii")
    if request.url.query:
        uri += "?" + request.url.query
    client = request.app.state.workbench
    outbound = client.build_request(request.method, uri)
    upstream = await client.send(outbound, stream=True)
    async def chunks():
        try:
            async for chunk in upstream.aiter_raw():
                yield chunk
        finally:
            await upstream.aclose()
    headers = {key: upstream.headers[key] for key in
               ("content-type", "content-length", "content-disposition", "cache-control", "x-content-type-options")
               if key in upstream.headers}
    return StreamingResponse(chunks(), status_code=upstream.status_code, headers=headers)
