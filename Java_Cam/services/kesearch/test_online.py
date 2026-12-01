"""Offline contracts for the two live providers and their native reader artifacts."""
from io import BytesIO
import json
import os
from pathlib import Path
import socket
from tempfile import TemporaryDirectory
from threading import Thread
import time
from unittest import TestCase
from unittest.mock import patch
from urllib.error import HTTPError
from zipfile import ZipFile

from deal_survey.mineru_api import DirectHTTPS, MinerUAPI, MinerUError
from pypdf import PdfWriter

from online import MinerUTransport, OnlineError, ProgressMinerU, process_online


class ProvidersTest(TestCase):
    def setUp(self):
        root = TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.folder = Path(root.name)
        writer = PdfWriter()
        writer.add_blank_page(width=200, height=300)
        writer.write(self.folder / "source.pdf")
        (self.folder / "job.json").write_text(json.dumps({
            "paper_id": "test-fixture", "title": "Catalogue Paper Title", "filename": "fixture.pdf",
        }))
        self.progress = []
        self.record = lambda *row: self.progress.append(row)
        keys = patch.dict(os.environ, {"KET_MINERU_API_TOKEN": "test-only", "ALIYUN_API_KEY": "test-only",
                                       "ALIYUN_BASE_URL": "", "ALIYUN_MODEL": "test-summary"})
        keys.start()
        self.addCleanup(keys.stop)

    def test_mineru_to_reader_and_reuse_receipt_without_llm(self):
        package = BytesIO()
        with ZipFile(package, "w") as archive:
            archive.writestr("full.md", "# Example survey")
            archive.writestr("fixture_content_list.json", json.dumps([
                {"type": "text", "page_idx": 0, "text_level": 1, "text": "Example survey"},
                {"type": "text", "page_idx": 0, "text_level": 2, "text": "1 Methods"},
                {"type": "text", "page_idx": 0, "text": "The survey cites a source [1]."},
                {"type": "text", "page_idx": 0, "text_level": 2, "text": "References"},
                {"type": "ref_text", "page_idx": 0, "text": "[1] A. Author. Example Research. 2020."},
            ]))
        ticks = [{"state": "running", "extract_progress": {"total_pages": 1, "extracted_pages": 1}},
                 {"state": "done", "full_zip_url": "https://download.test/signed"}]
        with (patch.object(MinerUAPI, "submit", return_value={"batch_id": "test-batch",
                    "upload_url": "https://upload.test/signed"}) as submit,
              patch.object(MinerUAPI, "upload"), patch.object(MinerUAPI, "poll", side_effect=ticks),
              patch.object(MinerUAPI, "result", return_value=package.getvalue()),
              patch("deal_survey.mineru_pdf.time.sleep"), patch("aliyun.fetch_bounded") as summary):
            for _ in range(2):
                self.assertEqual(process_online(self.folder, self.record), "Catalogue Paper Title")
            submit.assert_called_once()
            summary.assert_not_called()
        self.assertIn(("mineru", "MinerU 正在解析，第 1 / 1 页"), self.progress)
        self.assertEqual((self.folder / "cloud/full.md").read_text(), "# Example survey")
        reader = json.loads((self.folder / "reader.json").read_text())
        methods = next(s for s in reader["sections"] if s["title"] == "1 Methods")
        self.assertEqual(methods["references"][0]["quotes"][0]["page"], 1)
        self.assertNotEqual(reader["summary"]["source"], "aliyun")
        self.assertNotIn("signed", (self.folder / "cloud/state.json").read_text())

    def test_known_rejected_submission_may_be_retried(self):
        with patch.object(DirectHTTPS, "request", return_value=b'{"code":"A0211","msg":"expired"}') as submit:
            for _ in range(2):
                with self.assertRaisesRegex(OnlineError, "密钥无效或已过期"):
                    process_online(self.folder, self.record)
            self.assertEqual(submit.call_count, 2)

    def test_ambiguous_submission_does_not_resubmit(self):
        with patch.object(MinerUAPI, "submit", side_effect=TimeoutError("sensitive URL")) as submit:
            with self.assertRaisesRegex(OnlineError, "超时"):
                process_online(self.folder, self.record)
            with self.assertRaisesRegex(OnlineError, "上次云提交结果不明"):
                process_online(self.folder, self.record)
            submit.assert_called_once()

    def test_transient_download_failure_retries_the_same_signed_get(self):
        options = {"headers": {}, "deadline": time.monotonic() + 30, "body": None, "max_bytes": 1024}
        with (patch.object(DirectHTTPS, "request", side_effect=[MinerUError("connection_failed"), b"zip"]) as fetch,
              patch("online.time.sleep")):
            self.assertEqual(MinerUTransport().request("GET", "https://cdn.test/result", **options), b"zip")
            self.assertEqual(fetch.call_args_list[0], fetch.call_args_list[1])

    def test_host_socket_can_receive_only_an_official_cdn_result_url(self):
        address = str(self.folder / "mineru.sock")
        url = "https://cdn-mineru.openxlab.org.cn/pdf/file.zip?fixture-signature=abcd"
        requests = []
        with (socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener,
              patch.dict(os.environ, {"JAVACAM_MINERU_RESULT_SOCKET": address}),
              patch.object(MinerUAPI, "result", side_effect=MinerUError("connection_failed"))):
            listener.bind(address)
            listener.listen()
            def serve():
                for response in [b"OK 7\nZIPDATA", b"OK 1200\nshort", b"OK 999999999\n", b"ERR\n"]:
                    client, _ = listener.accept()
                    with client, client.makefile("rb") as stream:
                        requests.append(stream.readline(16384))
                        client.sendall(response)
            worker = Thread(target=serve, daemon=True)
            worker.start()
            api = ProgressMinerU("test-secret", "vlm", self.record)
            deadline = time.monotonic() + 5
            with patch("online._read_host_result") as fallback:
                for untrusted in ["https://cdn-mineru.openxlab.org.cn.evil.test/file", "http://cdn-mineru.openxlab.org.cn/x",
                                  "https://user:pass@cdn-mineru.openxlab.org.cn/x", url + "\nHEAD"]:
                    with self.assertRaises(MinerUError):
                        api.result(untrusted, deadline=deadline)
                fallback.assert_not_called()
            self.assertEqual(api.result(url, deadline=deadline), b"ZIPDATA")
            for _ in range(3):
                with self.assertRaises(MinerUError):
                    api.result(url, deadline=deadline)
            worker.join(1)
            self.assertFalse(worker.is_alive())
            self.assertEqual(requests, [(url + "\n").encode("ascii")] * 4)

    def test_aliyun_summary_is_explicit_and_preserves_original_on_error(self):
        path = self.folder / "reader.json"
        previous = {"text": "Original abstract.", "source": "abstract", "warning": None}
        path.write_text(json.dumps({"title": "Study", "summary": previous, "sections": [
            {"title": "Intro", "blocks": [{"kind": "text", "text": "Study evidence."}]}]}))
        failure = HTTPError("https://provider.invalid/private", 429, "private provider detail", None, None)
        reply = {"choices": [{"finish_reason": "stop", "message": {"content": "中文导读"}}]}
        with patch("aliyun.fetch_bounded", side_effect=[failure, json.dumps(reply).encode()]) as call:
            process_online(self.folder, self.record, True)
            fallback = json.loads(path.read_text())["summary"]
            self.assertEqual(fallback["text"], previous["text"])
            self.assertEqual(fallback["source"], previous["source"])
            self.assertNotIn("private", fallback["warning"])
            self.assertIn("配额", fallback["warning"])
            process_online(self.folder, self.record, True)
            process_online(self.folder, self.record, True)
            self.assertEqual(call.call_count, 2)
            request = call.call_args.args[0]
            self.assertEqual(request.full_url, "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions")
            self.assertEqual(request.get_header("Authorization"), "Bearer test-only")
            payload = json.loads(request.data)
            self.assertEqual(set(payload), {"model", "messages", "max_tokens", "enable_thinking"})
            self.assertEqual((payload["model"], payload["max_tokens"]), ("test-summary", 1200))
            self.assertIs(payload["enable_thinking"], False)
            self.assertEqual([m["role"] for m in payload["messages"]], ["system", "user"])
            self.assertIn("Study evidence.", payload["messages"][-1]["content"])
        self.assertEqual(json.loads(path.read_text())["summary"], {
            "source": "aliyun", "text": "中文导读", "warning": None})

    def test_existing_summary_and_missing_deployment_do_not_make_requests(self):
        path = self.folder / "reader.json"
        with patch("aliyun.fetch_bounded") as provider, patch.dict(os.environ, {"ALIYUN_MODEL": " "}):
            for source in ("aliyun", "abstract"):
                cached = {"text": "Existing text", "source": source, "warning": None}
                path.write_text(json.dumps({"title": "Study", "summary": cached}))
                process_online(self.folder, self.record, True)
                summary = json.loads(path.read_text())["summary"]
                self.assertEqual(summary["text"], cached["text"])
                self.assertEqual(summary["source"], source)
                if source == "aliyun":
                    self.assertEqual(summary, cached)
                else:
                    self.assertIn("请配置", summary["warning"])
            provider.assert_not_called()
