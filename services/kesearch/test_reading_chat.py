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
        self.settings = patch.dict("os.environ", {"ALIYUN_API_KEY": "test-only", "ALIYUN_MODEL": "text-test",
                                                  "ALIYUN_FIGURE_MODEL": "vision-test", "JAVACAM_WORKER_TOKEN": "test"})
        self.settings.start()
        self.addCleanup(self.settings.stop)

    def request(self, **fields):
        return ChatRequest(documentVersion=self.version, **fields)

    def reply(self, output):
        return {"finish_reason": "stop", "message": {"content": json.dumps(output)}}

    def test_chapter_brief_uses_only_mentioned_chapter_and_descendants(self):
        def answer(model, instructions, content, **options):
            self.assertEqual(model, "text-test")
            self.assertIn("生成简述", instructions)
            passages = json.loads(content)["passages"]
            self.assertEqual([p["quote"] for p in passages.values()], [self.first, self.second])
            return self.reply({"paragraphs": [{"kind": "survey", "text": "过滤可能漏掉证据 [S2]。", "sources": ["S2"]}]})
        with patch("aliyun.chat_choice", side_effect=answer) as provider:
            result = chat(self.folder, self.request(skill="brief", sectionIds=["s1"]))
            provider.assert_called_once()
        self.assertEqual(result["text"], "过滤可能漏掉证据。 [1]")
        self.assertEqual(result["sources"], [{"sectionId": "s2", "sectionTitle": "Filtering",
                                             "page": 2, "blockIndex": 2, "quote": self.second}])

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
