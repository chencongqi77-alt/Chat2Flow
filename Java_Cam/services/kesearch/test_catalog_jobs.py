import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
from time import monotonic, sleep
from unittest import TestCase
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient
from pypdf import PdfWriter

from app import app
from catalog_jobs import CatalogError, download_paper, WorkbenchStore
from deal_survey.server import RequestError


PAPER = "doi:10.1234/test.1"
TITLE = "A locally generated catalogue case"
PAPERS = {PAPER: {"title": TITLE, "filename": "A test (v2).pdf"}}


def write_pdf(filename, target, progress):
    writer = PdfWriter()
    writer.add_blank_page(width=300, height=400)
    writer.write(target)


def wait_for(store, job_id, status):
    deadline = monotonic() + 6
    while monotonic() < deadline:
        job = store.get(job_id)
        if job["status"] in {status, "failed"}:
            if job["status"] != status:
                raise AssertionError(job)
            return job
        sleep(.02)
    raise AssertionError(store.get(job_id))


class CatalogueTests(TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.enterContext(patch.dict(os.environ, {"JAVACAM_ONLINE_PROCESSING": "0"}))

    def test_concurrent_open_caches_one_reader_and_summary(self):
        started, release = Event(), Event()
        def summarize(folder, progress, summary_only):
            self.assertTrue(summary_only)
            progress("summary", "正在生成中文总结")
            started.set()
            if not release.wait(4):
                raise RuntimeError("timeout")
            path = folder / "reader.json"
            reader = json.loads(path.read_text())
            reader["summary"] = {"source": "aliyun", "text": "Generated summary"}
            path.write_text(json.dumps(reader))
            return reader["title"]

        with patch("catalog_jobs.download_paper", side_effect=write_pdf) as download:
            store = WorkbenchStore(self.root, PAPERS)
            try:
                with ThreadPoolExecutor(max_workers=8) as pool:
                    jobs = list(pool.map(store.open_paper, [PAPER] * 12))
                ids = {job["id"] for job in jobs}
                self.assertEqual(len(ids), 1)
                job_id = ids.pop()
                ready = wait_for(store, job_id, "ready")
                self.assertTrue(ready["has_reader"] and ready["has_pdf"])
                self.assertEqual(ready["title"], TITLE)
                self.assertEqual(json.loads((self.root / job_id / "reader.json").read_text())["title"], TITLE)
                with patch("catalog_jobs.process_online", side_effect=summarize) as model, patch("aliyun.configured", return_value=True):
                    self.assertEqual(store.summarize(job_id)["status"], "queued")
                    self.assertTrue(started.wait(2))
                    self.assertEqual(store.summarize(job_id)["status"], "running")
                    release.set()
                    wait_for(store, job_id, "ready")
                    self.assertEqual(store.summarize(job_id)["status"], "ready")
                    self.assertEqual(model.call_count, 1)
            finally:
                release.set()
                store.close()
            store = WorkbenchStore(self.root, PAPERS)
            try:
                self.assertEqual(store.open_paper(PAPER)["id"], job_id)
                self.assertEqual(store.open_paper(PAPER)["status"], "ready")
                self.assertEqual(download.call_count, 1)
            finally:
                store.close()

    def test_download_failure_and_interrupted_parse_retry_same_job(self):
        def download(filename, target, progress):
            raise CatalogError("馆藏下载失败，请重试。")
        store = WorkbenchStore(self.root, PAPERS, download=download)
        try:
            job_id = store.open_paper(PAPER)["id"]
            failed = wait_for(store, job_id, "failed")
            self.assertEqual(failed["message"], "馆藏下载失败，请重试。")
            self.assertFalse(failed["has_pdf"])
            self.assertEqual(store.open_paper(PAPER)["status"], "failed")
        finally:
            store.close()
        # Simulate stopping after source publication but before the reader has been written.
        folder = self.root / job_id
        path = folder / "job.json"
        interrupted = json.loads(path.read_text())
        interrupted.update(status="running", stage="mineru")
        path.write_text(json.dumps(interrupted))
        write_pdf(PAPERS[PAPER]["filename"], folder / "source.pdf", None)
        with patch("catalog_jobs.download_paper") as download:
            store = WorkbenchStore(self.root, PAPERS)
            try:
                recovered = store.open_paper(PAPER)
                self.assertEqual(recovered["status"], "failed")
                self.assertIn("重启", recovered["message"])
                store.retry(job_id)
                self.assertTrue(wait_for(store, job_id, "ready")["has_reader"])
                download.assert_not_called()
                with self.assertRaises(RequestError):
                    store.retry(job_id)
            finally:
                store.close()

    def test_source_is_pinned_and_partial_download_does_not_publish(self):
        target = self.root / "source.pdf"
        seen = []
        def serve(request):
            seen.append(request.url)
            return httpx.Response(200, content=b"not a PDF")
        with httpx.Client(transport=httpx.MockTransport(serve)) as client, patch("catalog_jobs.httpx.stream", side_effect=client.stream):
            with self.assertRaisesRegex(CatalogError, "PDF 文件头"):
                download_paper("Test 100%.pdf", target, lambda *args: None)
        self.assertFalse(target.exists())
        self.assertEqual(list(self.root.iterdir()), [])
        self.assertEqual(seen[0].host, "raw.githubusercontent.com")
        self.assertRegex(str(seen[0]), r"/[0-9a-f]{40}/SurveyLibrary/papers/Test%20100%25.pdf$")

    def test_http_opens_doi_and_polls_the_upstream_reader(self):
        with patch.dict(os.environ, {"DATA_DIR": str(self.root), "JAVACAM_WORKER_TOKEN": "unit-test"}), patch("app.load_papers", return_value=PAPERS), \
             patch("catalog_jobs.download_paper", side_effect=write_pdf), TestClient(app, base_url="http://127.0.0.1") as client:
            self.assertEqual(client.get("/api/jobs").status_code, 403)
            client.headers["X-Javacam-Worker"] = "unit-test"
            with patch.dict(os.environ, {"JAVACAM_WORKER_TOKEN": ""}):
                self.assertEqual(client.get("/api/jobs").status_code, 403)
            self.assertEqual(client.post("/api/jobs").status_code, 405)
            self.assertEqual(client.get("/api/jobs").json()["jobs"], [])
            wrong = client.post("/api/papers/read", json={"paper_id": "unlisted"})
            self.assertEqual(wrong.status_code, 404)
            foreign = client.post("/api/papers/read", json={"paper_id": PAPER}, headers={"origin": "https://other.example"})
            self.assertEqual(foreign.status_code, 403)
            start = client.post("/api/papers/read", json={"paper_id": PAPER})
            self.assertEqual(start.status_code, 202)
            job_id = start.json()["id"]
            wait_for(app.state.store, job_id, "ready")
            self.assertEqual(client.get(f"/api/jobs/{job_id}/reader").json()["title"], TITLE)
            self.assertTrue(client.get(f"/api/jobs/{job_id}/pdf").content.startswith(b"%PDF-"))
            self.assertEqual(client.post("/api/papers/read", json={"paper_id": PAPER}).status_code, 200)
            with patch("aliyun.configured", return_value=False):
                self.assertEqual(client.post(f"/api/jobs/{job_id}/summary").status_code, 503)

    def test_translate_reader_excerpt(self):
        settings = {"DATA_DIR": str(self.root), "JAVACAM_WORKER_TOKEN": "unit-test", "ALIYUN_API_KEY": ""}
        with (patch.dict(os.environ, settings), patch("app.load_papers", return_value=PAPERS),
              patch("catalog_jobs.download_paper", side_effect=write_pdf),
              TestClient(app, base_url="http://127.0.0.1") as client,
              patch("aliyun.fetch_bounded") as provider):
            client.headers["X-Javacam-Worker"] = "unit-test"
            start = client.post("/api/papers/read", json={"paper_id": PAPER})
            self.assertEqual(start.status_code, 202)
            job_id = start.json()["id"]
            wait_for(app.state.store, job_id, "ready")
            path = f"/api/jobs/{job_id}/translation"
            excerpt = {"text": " A. Naive RAG "}
            for invalid in ["  ", "x" * 3001]:
                self.assertEqual(client.post(path, json={"text": invalid}).status_code, 422)
            self.assertEqual(client.post(path, json=excerpt).status_code, 503)
            provider.assert_not_called()
            with patch.dict(os.environ, {"ALIYUN_BASE_URL": "https://custom.example/compatible-mode/v1/",
                                         "ALIYUN_API_KEY": "test-only", "ALIYUN_MODEL": "summary-only",
                                         "ALIYUN_TRANSLATION_MODEL": ""}):
                provider.return_value = json.dumps({"choices": [
                    {"finish_reason": "stop", "message": {"content": "A. 朴素 RAG"}}
                ]}).encode()
                result = client.post(path, json=excerpt)
                self.assertEqual(provider.call_args.args[0].full_url,
                                 "https://custom.example/compatible-mode/v1/chat/completions")
                self.assertEqual(json.loads(provider.call_args.args[0].data)["model"], "summary-only")
                with patch.dict(os.environ, {"ALIYUN_TRANSLATION_MODEL": "translation-only",
                                             "ALIYUN_BASE_URL": provider.call_args.args[0].full_url}):
                    self.assertEqual(client.post(path, json=excerpt).status_code, 200)
                    self.assertEqual(json.loads(provider.call_args.args[0].data)["model"], "translation-only")
                    self.assertEqual(provider.call_args.args[0].full_url,
                                     "https://custom.example/compatible-mode/v1/chat/completions")
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.json(), {"text": "A. 朴素 RAG"})
            self.assertEqual(result.headers["cache-control"], "no-store")
            self.assertEqual(json.loads(provider.call_args.args[0].data)["messages"][-1],
                             {"role": "user", "content": excerpt["text"].strip()})
