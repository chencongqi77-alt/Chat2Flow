import base64
import json
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import app
from reading_chat import ChatRequest, chat


class ReadingChatTest(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name) / ("a" * 32)
        self.folder.mkdir()
        self.version = sha256(b"survey").hexdigest()
        (self.folder / "source.pdf").write_bytes(b"survey")
        self.first = "Reading notes are produced before the final answer to handle noisy documents."
        self.second = "A classifier using textual entailment can discard relevant evidence by mistake."
        self.other = "This unrelated chapter describes the structure of a different neural network."
        def section(sid, heading, parent, text, page):
            return {"id": sid, "parent_id": parent, "level": 1 if not parent else 2,
                    "title": heading, "page": page, "references": [], "blocks": [
                        {"block_index": page, "type": "text", "text": text, "page": page}]}
        sections = [section("s1", "Noise", None, self.first, 1),
                    section("s2", "Filtering", "s1", self.second, 2),
                    section("s3", "Architecture", None, self.other, 3)]
        (self.folder / "reader.json").write_text(json.dumps({"title": "Survey", "pages": 3, "sections": sections}))
        (self.folder / "cloud").mkdir()
        (self.folder / "cloud/full.md").write_text("\n\n".join([self.first, self.second, self.other]))
        self.settings = patch.dict("os.environ", {"ALIYUN_API_KEY": "test-only", "CHAT_ALIYUN_API_KEY": "",
                                                  "ALIYUN_MODEL": "text-test",
                                                  "ALIYUN_FIGURE_MODEL": "vision-test", "JAVACAM_WORKER_TOKEN": "test"})
        self.settings.start()
        self.addCleanup(self.settings.stop)

    def request(self, **fields):
        return ChatRequest(documentVersion=self.version, **fields)

    def reply(self, output):
        return {"finish_reason": "stop", "message": {"content": json.dumps(output)}}

    def test_chat_key_is_scoped_to_reading_chat_and_preserves_global_fallback(self):
        import aliyun
        output = self.reply({"paragraphs": [{"kind": "survey", "text": "原文论点", "sources": ["S1"]}]})
        with patch("aliyun.fetch_bounded", return_value=json.dumps({"choices": [output]})) as transport:
            with patch.dict("os.environ", {"ALIYUN_API_KEY": "", "CHAT_ALIYUN_API_KEY": "chat-test"}):
                self.assertFalse(aliyun.configured("text-test"))
                with self.assertRaises(ValueError):
                    aliyun.chat_choice("text-test", "background", "data", max_tokens=8, timeout=1)
                transport.assert_not_called()
                result = chat(self.folder, self.request(text="请解释这一章。"))
                self.assertIn("[1]", result["text"])
                self.assertEqual(transport.call_args.args[0].get_header("Authorization"), "Bearer chat-test")
            chat(self.folder, self.request(text="请解释这一章。"))
            self.assertEqual(transport.call_args.args[0].get_header("Authorization"), "Bearer test-only")

    def test_chapter_brief_uses_only_mentioned_chapter_and_descendants(self):
        def answer(model, instructions, content, **options):
            self.assertEqual(model, "text-test")
            self.assertIn("生成简述", instructions)
            passages = json.loads(content)["passages"]
            self.assertEqual([p["quote"] for p in passages.values()], [self.first, self.second])
            return self.reply({"paragraphs": [{"kind": "survey", "text": "过滤可能漏掉证据（如 S2 所述） [S2]。", "sources": ["S2"]}]})
        with patch("aliyun.chat_choice", side_effect=answer) as provider:
            result = chat(self.folder, self.request(skill="brief", sectionIds=["s1"]))
            provider.assert_called_once()
        self.assertEqual(result["text"], "过滤可能漏掉证据。 [1]")
        self.assertEqual(result["sources"], [{"sectionId": "s2", "sectionTitle": "Filtering",
                                             "page": 2, "blockIndex": 2, "quote": self.second}])

    def test_pdf_selection_is_a_hint_and_only_indexed_passages_can_be_cited(self):
        def answer(model, instructions, content, **options):
            self.assertIn("Markdown", instructions)
            query = json.loads(content)
            self.assertEqual(query["request"], "这个方法有什么局限？")
            self.assertEqual(query["pdfSelection"], {"firstPage": 2, "lastPage": 3, "text": "textual entailment"})
            self.assertEqual(query["passages"]["S1"]["quote"], self.second)
            return self.reply({"paragraphs": [
                {"kind": "survey", "text": "| 方法 | 风险 |\n| --- | --- |\n| 分类器 | 误删证据 |", "sources": ["S1"]},
                {"kind": "survey", "text": "~~~txt\n[1]\n~~~", "sources": ["S1"]}]})
        prompt = "这个方法有什么局限？\n\n【PDF 选文 · 第 2–3 页】\ntextual entailment"
        with patch("aliyun.chat_choice", side_effect=answer):
            result = chat(self.folder, self.request(text=prompt))
        self.assertIn("误删证据 |\n\n[1]", result["text"])
        self.assertTrue(result["text"].endswith("~~~\n\n[1]"))
        self.assertEqual([s["page"] for s in result["sources"]], [2])

    def test_pdf_selection_respects_scope_without_trusting_a_forged_page(self):
        with patch.dict("os.environ", {"ALIYUN_API_KEY": ""}):
            for page in (2, 89):
                prompt = f"解释选文\n\n【PDF 选文 · 第 {page} 页】\ntextual entailment"
                result = chat(self.folder, self.request(text=prompt))
                self.assertEqual([s["page"] for s in result["sources"]], [2])
                scoped = chat(self.folder, self.request(text=prompt, sectionIds=["s3"]))
                self.assertFalse(scoped["sources"])

    def test_local_lookup_never_calls_provider_or_pads_an_unmatched_query(self):
        with patch.dict("os.environ", {"ALIYUN_API_KEY": ""}), patch("aliyun.chat_choice") as provider:
            result = chat(self.folder, self.request(text="What is textual entailment?", sectionIds=["s1"]))
            self.assertIn("本地原文检索", result["text"])
            self.assertIn("[1]", result["text"])
            self.assertEqual(result["sources"], [{"sectionId": "s2", "sectionTitle": "Filtering",
                                                  "page": 2, "blockIndex": 2, "quote": self.second}])
            for text in ("neural network", "does the", "火山喷发"):
                missing = chat(self.folder, self.request(text=text, sectionIds=["s1"]))
                self.assertEqual(missing["sources"], [])
                self.assertIn("没有找到", missing["text"])
            provider.assert_not_called()

    def test_unconfigured_brief_shows_only_scoped_originals_and_rejects_images(self):
        from deal_survey.server import RequestError
        with patch.dict("os.environ", {"ALIYUN_API_KEY": ""}), patch("aliyun.chat_choice") as provider:
            result = chat(self.folder, self.request(skill="brief", sectionIds=["s2", "s3"]))
            self.assertIn("暂时无法生成简述", result["text"])
            self.assertEqual([s["quote"] for s in result["sources"]], [self.second, self.other])
            with self.assertRaises(RequestError) as error:
                chat(self.folder, self.request(images=[{"name":"a.png", "mimeType":"image/png", "data":"YQ=="}]))
            self.assertEqual(error.exception.status, 503)
            provider.assert_not_called()

    def test_local_bilingual_search_uses_only_quoted_evidence(self):
        text = "Factuality hallucination is a distinct category discussed by this survey."
        for filename in ("reader.json", "cloud/full.md"):
            path = self.folder / filename
            path.write_text(path.read_text().replace(self.first, text))
        with patch.dict("os.environ", {"ALIYUN_API_KEY": ""}):
            result = chat(self.folder, self.request(text="什么是事实性幻觉？"))
        self.assertEqual([s["quote"] for s in result["sources"]], [text])

    def test_prior_image_and_messages_reach_the_vision_model_in_order(self):
        # A known one-pixel PNG stands in for an authenticated user's previous attachment.
        data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
        image = {"name": "pixel.png", "mimeType": "image/png", "data": data}
        def answer(model, _, current, **options):
            self.assertEqual(model, "vision-test")
            history = options["history"]
            self.assertEqual([h["role"] for h in history], ["user", "assistant"])
            self.assertEqual(history[0]["content"][1]["image_url"]["url"], "data:image/png;base64," + data)
            self.assertIn("Noise", history[0]["content"][0]["text"])
            self.assertIn("生成简述", history[0]["content"][0]["text"])
            self.assertEqual(json.loads(current)["request"], "图中是什么颜色？")
            return self.reply({"paragraphs": [{"kind": "image", "text": "白色。", "sources": []}]})
        with patch("aliyun.chat_choice", side_effect=answer):
            out = chat(self.folder, self.request(text="图中是什么颜色？", history=[
                {"role": "user", "text": "", "skill": "brief", "images": [image], "sectionIds": ["s1"]},
                {"role": "assistant", "text": "看到了。"}]))
        self.assertEqual(out, {"text": "白色。", "sources": []})

    def test_worker_route_requires_token_current_version_and_a_real_chapter(self):
        # Use an existing ready reader without starting the parser queue or a network worker.
        root = self.folder.parent
        store = SimpleNamespace(root=root, get=lambda _: {"has_reader": True})
        client = TestClient(app, base_url="http://127.0.0.1")
        self.addCleanup(client.close)
        with patch.object(app.state, "store", store, create=True):
            url = f"/internal/jobs/{self.folder.name}/chat"
            body = {"documentVersion": self.version, "text": "你好", "sectionIds": ["wrong-chapter"]}
            self.assertEqual(client.post(url, json=body).status_code, 403)
            headers = {"x-javacam-worker": "test"}
            self.assertEqual(client.post(url, json={**body, "documentVersion": "0"*64}, headers=headers).status_code, 409)
            self.assertEqual(client.post(url, json=body, headers=headers).status_code, 422)

    def test_unknown_evidence_id_and_spoofed_image_are_rejected(self):
        from deal_survey.server import RequestError
        invalid = self.reply({"paragraphs": [{"kind": "survey", "text": "错误的引用。", "sources": ["S999"]}]})
        with patch("aliyun.chat_choice", return_value=invalid) as model, self.assertRaises(RequestError) as error:
            chat(self.folder, self.request(text="请解释。"))
        self.assertEqual((error.exception.status, model.call_count), (502, 2))
        bad = {"mimeType": "image/jpeg", "name": "invalid.jpg", "data": base64.b64encode(b"plain text").decode()}
        with patch("aliyun.chat_choice") as model, self.assertRaises(RequestError) as error:
            chat(self.folder, self.request(images=[bad]))
        self.assertEqual(error.exception.status, 422)
        model.assert_not_called()
