"""Serve the original Deal_survey jobs protocol and the Java stack readiness endpoint."""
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
from exploration import analyze_figure, document_manifest
from online import OnlineError, translate_excerpt
from reading_citations import reading_citations
from research_evolution import research_evolution
from survey_map_jobs import SurveyMapJobs


@asynccontextmanager
async def lifespan(app):
    workspace = Path(os.environ.get("DATA_DIR", "/data")) / "workspace"
    store = WorkbenchStore(workspace, load_papers())
    app.state.store = store
    try:
        server = SurveyHTTPServer(("127.0.0.1", 0), store, WEB_ROOT)
    except BaseException:
        store.close()
        raise
    worker = Thread(target=server.serve_forever, daemon=True)
    worker.start()
    app.state.survey_maps = SurveyMapJobs()
    try:
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{server.server_port}",
                                     trust_env=False, timeout=90) as app.state.workbench:
            yield
    finally:
        app.state.survey_maps.close()
        server.shutdown()
        server.server_close()
        worker.join()


app = FastAPI(title="JAVA_Cam KESearch", docs_url=None, redoc_url=None, lifespan=lifespan)


@app.middleware("http")
async def internal_worker(request, call_next):
    token = os.environ.get("JAVACAM_WORKER_TOKEN", "")
    if request.url.path != "/health" and (not token or not compare_digest(
            request.headers.get("x-javacam-worker", "").encode(), token.encode())):
        return JSONResponse({"error": "请通过 Java 工作台访问"}, status_code=403)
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
    folder = ready_folder(request, job_id)
    reader = json.loads((folder / "reader.json").read_text())
    return {"title": reader["title"], "pages": reader.get("pages"), "sections": [
        {key: section.get(key) for key in ("id", "title", "parent_id", "level", "page")}
        for section in reader.get("sections", [])]}


@app.get("/api/jobs/{job_id}/exploration")
def exploration(job_id: str, request: Request):
    return document_manifest(ready_folder(request, job_id))


@app.get("/api/jobs/{job_id}/research-evolution")
def evolution(job_id: str, request: Request):
    folder = ready_folder(request, job_id)
    result = research_evolution(folder, public_catalogue=request.app.state.store.is_public_catalogue(job_id))
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@app.api_route("/api/jobs/{job_id}/survey-map", methods=["GET", "POST"])
def survey_map(job_id: str, request: Request):
    folder = ready_folder(request, job_id)
    result = request.app.state.survey_maps.view(folder, start=request.method == "POST")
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
