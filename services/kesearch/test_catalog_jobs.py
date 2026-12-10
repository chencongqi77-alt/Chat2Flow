import json
import os
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
from queue import Queue
from tempfile import TemporaryDirectory
from threading import Event
from time import monotonic, sleep
from unittest import TestCase
from unittest.mock import patch
from uuid import NAMESPACE_URL, uuid5

import httpx
from fastapi.testclient import TestClient
from pypdf import PdfWriter

from app import app
from catalog_jobs import (catalogue_identity, CatalogError, download_paper, load_papers, PINNED_PDF_ROOT,
                          PUBLIC_PDF_ROOT, WorkbenchStore)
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
        self.catalogue_papers = self.root / "catalogue-papers"
        self.enterContext(patch("catalog_jobs.CATALOG_PDF_DIRECTORY", self.catalogue_papers))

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

    def test_relocated_repository_path_quotes_names_and_rejects_invalid_pdf(self):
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
        self.assertEqual([str(url) for url in seen], [PUBLIC_PDF_ROOT + "Test%20100%25.pdf"])

    def test_mirror_retries_and_checks_manifest_before_publishing(self):
        target = self.root / "source.pdf"
        url = "https://mirror.example.test/data/paper.pdf"
        body = b"%PDF-reviewed edition"
        digest = sha256(body).hexdigest()
        attempts = iter([httpx.Response(503), httpx.Response(200,content=b"%PDF-wrong"), httpx.Response(200,content=body)])
        def serve(request):
            self.assertEqual(str(request.url), url)
            return next(attempts)
        with patch.dict(os.environ,CATALOG_PDF_BASE_URL="https://mirror.example.test/data"), patch("catalog_jobs.sleep"), \
                httpx.Client(transport=httpx.MockTransport(serve)) as client, patch("catalog_jobs.httpx.stream",side_effect=client.stream):
            with self.assertRaisesRegex(CatalogError,"SHA-256"):
                download_paper(url,target,lambda *args:None,digest)
            self.assertEqual(list(self.root.iterdir()), [])
            download_paper(url,target,lambda *args:None,digest)
            self.assertEqual(target.read_bytes(), body)

    def test_local_public_library_uses_no_network(self):
        self.catalogue_papers.mkdir()
        source = self.catalogue_papers / "Available.pdf"
        write_pdf("", source, None)
        target = self.root / "source.pdf"
        with patch("catalog_jobs.catalogue_pdf_response") as fetch:
            download_paper(source.name, target, lambda *args: None)
        fetch.assert_not_called()
        self.assertEqual(target.read_bytes(), source.read_bytes())

    def test_missing_relocated_pdf_falls_back_to_pinned_snapshot(self):
        target = self.root / "source.pdf"
        source = self.root / "sample.pdf"
        write_pdf("", source, None)
        seen = []

        def serve(request):
            seen.append(str(request.url))
            if seen[-1].startswith(PUBLIC_PDF_ROOT):
                return httpx.Response(404)
            return httpx.Response(200, content=source.read_bytes())

        with httpx.Client(transport=httpx.MockTransport(serve)) as client, patch("catalog_jobs.httpx.stream", side_effect=client.stream):
            download_paper("Legacy.pdf", target, lambda *args: None)
        self.assertEqual(seen, [PUBLIC_PDF_ROOT + "Legacy.pdf", PINNED_PDF_ROOT + "Legacy.pdf"])
        self.assertEqual(target.read_bytes(), source.read_bytes())

    def test_migration_keeps_existing_reader_job_id(self):
        identity, _ = catalogue_identity("2312.10997", {"filename": "2312.10997v5.pdf"})
        self.assertEqual(uuid5(NAMESPACE_URL, identity).hex, "17417517e14f53e1b974d6bcb634bc8c")

    def test_supplemental_arxiv_source_uses_the_same_persistent_reader(self):
        paper_id = "2604.10098"
        pdf_url = f"https://arxiv.org/pdf/{paper_id}v2"
        index = self.root / "index.json"
        index.write_text(json.dumps([
            {"id": PAPER, "title": TITLE, "pdf": "papers/Pinned.pdf"},
            {"id": paper_id, "arxivId": paper_id, "title": TITLE,
             "pdf": f"papers/{paper_id}v2.pdf", "pdfUrl": pdf_url},
        ]))
        papers = load_papers(index)
        self.assertEqual(papers[PAPER]["filename"], "Pinned.pdf")

        def serve(request):
            self.assertEqual(str(request.url), pdf_url)
            pdf = self.root / "test.pdf"
            write_pdf("", pdf, None)
            return httpx.Response(200, content=pdf.read_bytes())

        with httpx.Client(transport=httpx.MockTransport(serve)) as client, patch("catalog_jobs.httpx.stream", side_effect=client.stream):
            store = WorkbenchStore(self.root / "jobs", papers)
            try:
                job_id = store.open_paper(paper_id)["id"]
                job = wait_for(store, job_id, "ready")
                self.assertEqual(job["filename"], f"{paper_id}v2.pdf")
                self.assertEqual(job_id, uuid5(NAMESPACE_URL, pdf_url).hex)
                self.assertEqual(job["catalog_revision"], f"arxiv:{paper_id}v2")
                self.assertTrue(job["has_reader"] and store.is_public_catalogue(job_id))
                self.assertEqual(store.open_paper(paper_id)["id"], job_id)
            finally:
                store.close()

    def test_cached_supplement_reuses_existing_identity_and_skips_download(self):
        pdf_url = "https://aclanthology.org/2026.findings-emnlp.1194.pdf"
        papers = {PAPER: {**PAPERS[PAPER], "pdf_url": pdf_url}}
        self.catalogue_papers.mkdir()
        cached = self.catalogue_papers / PAPERS[PAPER]["filename"]
        write_pdf("", cached, None)
        with patch("catalog_jobs.download_paper") as download:
            store = WorkbenchStore(self.root / "jobs", papers)
            try:
                job_id = store.open_paper(PAPER)["id"]
                job = wait_for(store, job_id, "ready")
                self.assertEqual(job_id, uuid5(NAMESPACE_URL, f"{pdf_url}#{PAPER}").hex)
                self.assertEqual(job["catalog_revision"], "pdf:" + sha256(pdf_url.encode()).hexdigest())
                self.assertEqual(job["parser"], "local")
                self.assertTrue(job["has_reader"] and store.is_public_catalogue(job_id))
                self.assertEqual((store.root / job_id / "source.pdf").read_bytes(), cached.read_bytes())
                self.assertEqual(store.open_paper(PAPER)["id"], job_id)
                download.assert_not_called()
            finally:
                store.close()

    def test_invalid_cached_supplement_falls_back_to_its_catalogue_source(self):
        pdf_url = "https://aclanthology.org/2026.findings-emnlp.1194.pdf"
        papers = {PAPER: {**PAPERS[PAPER], "pdf_url": pdf_url}}
        self.catalogue_papers.mkdir()
        cached = self.catalogue_papers / PAPERS[PAPER]["filename"]
        cached.write_bytes(b"not a PDF")
        with patch("catalog_jobs.download_paper", side_effect=write_pdf) as download:
            store = WorkbenchStore(self.root / "jobs", papers)
            try:
                job_id = store.open_paper(PAPER)["id"]
                wait_for(store, job_id, "ready")
                folder = store.root / job_id
                download.assert_called_once()
                self.assertEqual(download.call_args.args[:2], (pdf_url, folder / "source.pdf"))
                self.assertEqual(list(folder.glob(".pdf-*")), [])
                self.assertEqual(cached.read_bytes(), b"not a PDF")
            finally:
                store.close()

    def test_publisher_pdf_and_metadata_only_records_use_the_same_catalogue(self):
        paper_id = "doi:10.18653/2026.findings-emnlp.1194"
        source_only = "openreview:paperWithoutPdf"
        pdf_url = "https://aclanthology.org/2026.findings-emnlp.1194.pdf"
        index = self.root / "index.json"
        index.write_text(json.dumps([
            {"id": paper_id, "arxivId": None, "title": TITLE, "pdf": "papers/2026.findings-emnlp.1194.pdf",
             "pdfUrl": pdf_url, "access": "open_pdf"},
            {"id": source_only, "arxivId": None, "title": TITLE, "pdf": "", "access": "source_only"},
        ]))
        papers = load_papers(index)
        self.assertNotIn("/", papers[paper_id]["filename"])
        store = WorkbenchStore(self.root / "jobs", papers, download=write_pdf)
        try:
            with self.assertRaisesRegex(RequestError, "已收录题录"):
                store.open_paper(source_only)
            job = wait_for(store, store.open_paper(paper_id)["id"], "ready")
            self.assertTrue(store.is_public_catalogue(job["id"]))
            self.assertTrue(job["has_reader"])
        finally:
            store.close()

    def test_catalogue_download_revalidates_redirect_destination(self):
        seen = []

        def redirect(request):
            seen.append(str(request.url))
            return httpx.Response(302, headers={"Location": "http://127.0.0.1/private"})

        source = "https://aclanthology.org/2026.findings-emnlp.1194.pdf"
        target = self.root / "source.pdf"
        with httpx.Client(transport=httpx.MockTransport(redirect)) as client, patch("catalog_jobs.httpx.stream", side_effect=client.stream):
            with self.assertRaisesRegex(CatalogError, "重定向到未收录的来源"):
                download_paper(source, target, lambda *_: None)
        self.assertEqual(seen, [source])
        self.assertFalse(target.exists())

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

    def test_catalogue_and_managed_upload_schedule_maps_when_parsing_finishes(self):
        scheduled = Queue()

        def record(folder):
            job = json.loads((folder / "job.json").read_text())
            scheduled.put((folder.name, job["status"], (folder / "reader.json").is_file()))

        settings = {"DATA_DIR": str(self.root), "JAVACAM_WORKER_TOKEN": "unit-test"}
        with (patch.dict(os.environ, settings), patch("app.load_papers", return_value=PAPERS),
              patch("catalog_jobs.download_paper", side_effect=write_pdf),
              patch("app.SurveyMapJobs.ensure", side_effect=record),
              TestClient(app, base_url="http://127.0.0.1") as client):
            client.headers["X-Javacam-Worker"] = "unit-test"
            catalogue_id = client.post("/api/papers/read", json={"paper_id": PAPER}).json()["id"]
            self.assertEqual(scheduled.get(timeout=5), (catalogue_id, "ready", True))

            upload_id = "5" * 32
            folder = self.root / "workspace" / upload_id
            folder.mkdir()
            filename = "A managed PDF upload.pdf"
            write_pdf(filename, folder / "source.pdf", None)
            job = {"id": upload_id, "filename": filename, "title": filename,
                   "status": "queued", "stage": "queued", "document_version": "a" * 64}
            (folder / "job.json").write_text(json.dumps(job))
            self.assertEqual(client.post(f"/internal/uploads/{upload_id}").status_code, 200)
            self.assertEqual(scheduled.get(timeout=5), (upload_id, "ready", True))

    def test_worker_restart_schedules_only_jobs_with_reader_artifacts(self):
        parsed_id, pending_id = "7" * 32, "8" * 32
        for job_id in (parsed_id, pending_id):
            folder = self.root / job_id
            folder.mkdir()
            (folder / "job.json").write_text(json.dumps({"id": job_id, "title": TITLE, "status": "running"}))
        folder = self.root / parsed_id
        (folder / "reader.json").write_text(json.dumps({"title": TITLE, "sections": []}))
        with patch("app.SurveyMapJobs.ensure") as ensure:
            store = WorkbenchStore(self.root, PAPERS, ensure_survey_map=ensure)
            try:
                ensure.assert_called_once_with(folder)
                self.assertTrue(store.read_job(parsed_id)["has_reader"])
                self.assertEqual(ensure.call_count, 2)
                self.assertFalse(store.read_job(pending_id)["has_reader"])
                self.assertEqual(ensure.call_count, 2)
            finally:
                store.close()

    def test_retired_catalogue_cache_is_hidden_and_never_reprocessed(self):
        retired_id = "1" * 32
        upload_id = "2" * 32
        workspace = self.root / "workspace"
        for job_id in (retired_id, upload_id):
            folder = workspace / job_id
            folder.mkdir(parents=True)
            write_pdf("", folder / "source.pdf", None)
            (folder / "reader.json").write_text(json.dumps({"title": TITLE, "sections": []}))
            job = {"id": job_id, "title": TITLE, "filename": "Cached.pdf", "status": "ready", "stage": "ready",
                   "created_at": "2026-12-01T00:00:00+00:00"}
            if job_id == retired_id:
                job.update(paper_id="retired-paper", link_check={"status": "running"})
            (folder / "job.json").write_text(json.dumps(job))

        upload_linked = Event()
        def link_check(_store, job_id):
            if job_id == upload_id:
                upload_linked.set()

        settings = {"DATA_DIR": str(self.root), "JAVACAM_WORKER_TOKEN": "unit-test"}
        with (patch.dict(os.environ, settings), patch("app.load_papers", return_value=PAPERS),
              patch("catalog_jobs.download_paper") as download,
              patch("catalog_jobs.process_document") as parse,
              patch("catalog_jobs.process_online") as online,
              patch("app.SurveyMapJobs.ensure") as map_job,
              patch.object(WorkbenchStore, "_run_link_check", autospec=True, side_effect=link_check) as links,
              TestClient(app, base_url="http://127.0.0.1") as client):
            client.headers["X-Javacam-Worker"] = "unit-test"
            base = f"/api/jobs/{retired_id}"
            listed = client.get("/api/jobs")
            self.assertEqual(listed.status_code, 200)
            self.assertEqual([job["id"] for job in listed.json()["jobs"]], [upload_id])
            for route in ("", "/reader", "/pdf", "/outline", "/survey-map"):
                self.assertEqual(client.get(base + route).status_code, 410, route)
            for route in ("/retry", "/summary", "/recheck-links"):
                self.assertEqual(client.post(base + route).status_code, 410, route)
            self.assertEqual(client.post("/api/papers/read", json={"paper_id": "retired-paper"}).status_code, 404)
            self.assertEqual(client.get(f"/api/jobs/{upload_id}/pdf").status_code, 200)

            store = app.state.store
            self.assertFalse(store.is_public_catalogue(retired_id))
            with self.assertRaises(RequestError) as denied:
                store.process_reading(workspace / retired_id, lambda *_: None, summary_only=True)
            self.assertEqual(denied.exception.status, 410)
            # Check both restored link work and a stale parse entry ahead of a normal job.
            store.queue.put((retired_id, "parse"))
            store.queue.put((upload_id, "links"))
            self.assertTrue(upload_linked.wait(4))
            links.assert_called_once_with(store, upload_id)
            map_job.assert_called_once_with(workspace / upload_id)
            download.assert_not_called()
            parse.assert_not_called()
            online.assert_not_called()
            self.assertTrue((workspace / retired_id / "source.pdf").is_file())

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
