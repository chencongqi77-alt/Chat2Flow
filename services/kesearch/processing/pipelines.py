"""Apply version checks to existing document algorithms and publish task-specific snapshots."""
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
from tempfile import NamedTemporaryFile

from deal_survey.mineru_pdf import _write_json
from deal_survey.server import RequestError, STAGES, _checking_links
from provider_usage import account
import aliyun
from evolution_snapshot import recipe_version
from exploration import file_digest
from online import OnlineError
from survey_map_jobs import _job_key


def task_hint(folder, operation, survey=None):
    version = file_digest(folder / "source.pdf")
    if operation == "summary":
        material = ["summary-v1", aliyun.chat_endpoint(), aliyun.model_name("ALIYUN_REPORT_MODEL")]
    elif operation == "evolution":
        material = [recipe_version(), survey["mapVersion"]]
    else:
        material = _job_key(folder)
    recipe = sha256(json.dumps(material).encode()).hexdigest()
    return {"operation": operation, "documentVersion": version, "pipelineVersion": recipe}


class StaleInput(Exception):
    pass


class DocumentPipelines:
    def __init__(self, store, maps, evolution, stop):
        self.store, self.maps, self.evolution = store, maps, evolution
        self.stop = stop

    def execute(self, cmd):
        folder = self.store.root / cmd["documentId"]
        marker = folder / ".provider-account"
        user = marker.read_text() if not folder.is_symlink() and not marker.is_symlink() and marker.is_file() else ""
        token = account.set(user)
        try:
            return self._execute(cmd)
        finally:
            account.reset(token)

    def _execute(self, cmd):
        job_id, operation = cmd["documentId"], cmd["operation"]
        folder = self.store.root / job_id
        if folder.is_symlink() or (folder / "job.json").is_symlink() or (folder / "source.pdf").is_symlink():
            raise StaleInput()
        with self.store.guard:
            if job_id not in self.store.jobs:
                job = json.loads((folder / "job.json").read_text())
                if job.get("id") != job_id:
                    raise StaleInput()
                self.store.jobs[job_id] = job
            job = self.store.get(job_id)
        pdf = folder / "source.pdf"
        source = cmd["documentVersion"]
        if source.startswith("catalog:"):
            if source != "catalog:" + job_id or not self.store.is_public_catalogue(job_id):
                raise StaleInput()
        elif file_digest(pdf) != source or job.get("document_version", source) != source:
            raise StaleInput()
        if operation == "parse":
            if cmd["pipelineVersion"] != "parse-v1":
                raise StaleInput()
            if not job["has_reader"]:
                def progress(stage, message=None):
                    self.store._set(job_id, "running", stage, message or STAGES[stage])
                try:
                    title = self.store.processor(folder, progress)
                    with self.store.guard:
                        self.store._index_reader(job_id)
                        self.store._set(job_id, "ready", "ready", STAGES["ready"], title=title)
                except Exception:
                    self.store._set(job_id, "failed", "failed", "文档处理失败，可重试。")
                    raise
            path = folder / "reader.json"
            if self.store.get(job_id)["status"] != "ready":
                recovered = json.loads(path.read_text())
                self.store._set(job_id, "ready", "ready", STAGES["ready"], title=recovered["title"])
            self.store.read_job(job_id)
            next_task = task_hint(folder, "survey-map")
        elif operation == "summary":
            if task_hint(folder, operation)["pipelineVersion"] != cmd["pipelineVersion"]:
                raise StaleInput()
            path = folder / "reader.json"
            with self.store.guard:
                if _checking_links(self.store.get(job_id)):
                    raise OnlineError("正在核对链接，请稍后生成总结。")
                saved = json.loads(path.read_text())
                complete = saved.get("summary", {}).get("source") == "aliyun"
                if not complete:
                    self.store._set(job_id, "running", "summary", "正在生成中文总结")
            if not complete:
                try:
                    self.store.processor(folder, lambda stage, message: self.store._set(job_id, "running", stage, message),
                                         summary_only=True)
                    saved = json.loads(path.read_text())
                    if saved.get("summary", {}).get("source") != "aliyun":
                        raise RequestError(422, "总结服务未能完成，原文仍可阅读。")
                except Exception:
                    self.store._set(job_id, "failed", "failed", "总结未完成，可阅读原文并重试。")
                    raise
            with self.store.guard:
                self.store._set(job_id, "ready", "ready", STAGES["ready"])
                self.store._index_reader(job_id)
            next_task = None
        elif operation == "survey-map":
            if task_hint(folder, operation)["pipelineVersion"] != cmd["pipelineVersion"]:
                raise StaleInput()
            view = self.maps.view(folder, start=True, synchronous=True)
            while view["status"] == "building" and not self.stop.wait(.3):
                view = self.maps.view(folder)
            self.check_view(view)
            path = self.artifact(folder, "survey-map-expanded.json", "survey-map.json")
            next_task = task_hint(folder, "evolution", view)
        else:
            survey = self.maps.view(folder)
            if survey["status"] != "ready" or task_hint(folder, operation, survey)["pipelineVersion"] != cmd["pipelineVersion"]:
                raise StaleInput()
            view = self.evolution.view(folder, survey, retry=True, synchronous=True)
            while view["status"] == "building" and not self.stop.wait(.3):
                view = self.evolution.view(folder, survey, schedule=False)
            self.check_view(view)
            path = self.artifact(folder, Path("reading/evolution-snapshots") / (view.get("version", "") + ".json"),
                                 "evolution-notes.json")
            next_task = None
        pdf_version = file_digest(pdf)
        if not source.startswith("catalog:") and pdf_version != source:
            raise StaleInput()
        if operation == "parse":
            pack = folder / "reading/survey.json"
            if pack.is_file():
                parsed = json.loads(pack.read_text()).get("source", {}).get("source_sha256")
                if parsed and parsed != pdf_version:
                    raise StaleInput()
        else:
            survey = self.maps.view(folder) if operation == "evolution" else None
            if survey is not None and survey["status"] != "ready":
                raise StaleInput()
            if task_hint(folder, operation, survey)["pipelineVersion"] != cmd["pipelineVersion"]:
                raise StaleInput()
        target = folder / "publications" / cmd["taskId"] / f"{cmd['attempt']}.json"
        if target.parent.parent.is_symlink() or target.parent.is_symlink() or not path.resolve().is_relative_to(folder):
            raise StaleInput()
        target.parent.mkdir(parents=True, exist_ok=True)
        snapshot = target.with_suffix(".artifact.json")
        # Pin the exact byte stream. Link enrichment and manual retries can replace the legacy reader later.
        if snapshot.is_symlink() or target.is_symlink():
            raise StaleInput()
        if not snapshot.exists():
            with NamedTemporaryFile(dir=target.parent, prefix=".publishing-") as staged:
                with path.open("rb") as source_file:
                    shutil.copyfileobj(source_file, staged)
                staged.flush()
                os.fsync(staged.fileno())
                os.link(staged.name, snapshot)
        receipt = dict(documentVersion=pdf_version, pipelineVersion=cmd["pipelineVersion"],
                       artifact=snapshot.relative_to(folder).as_posix(), sha256=file_digest(snapshot))
        _write_json(target, receipt)
        return dict(status="succeeded", stage="ready", artifactRef=target.relative_to(self.store.root).as_posix(),
                    **({"next": next_task} if next_task else {}))

    def check_view(self, view):
        if self.stop.is_set():
            raise InterruptedError()
        if view["status"] != "ready":
            raise OnlineError("产物生成失败")

    @staticmethod
    def artifact(folder, generated, demo_name):
        demo = folder / "demo" / demo_name
        return demo if demo.is_file() else folder / generated
