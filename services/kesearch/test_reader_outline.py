import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from reader_outline import reading_outline


def section(sid, title, page, level=1, parent="document"):
    return {"id": sid, "title": title, "page": page, "level": level, "parent_id": parent}


class ReaderOutlineTest(TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.folder = Path(directory.name)
        self.root = section("document", "Survey", 1, level=0, parent=None)

    def save(self, *sections):
        data = {"title": "Survey", "pages": 8, "sections": [self.root, *sections]}
        (self.folder / "reader.json").write_text(json.dumps(data))

    def test_publisher_boilerplate_removed_before_model_without_renumbering(self):
        intro = section("s3", "1 INTRODUCTION", 2)
        technical = section("s4", "2 Matching corresponding authors", 5)
        self.save(section("s1", "ACM Reference Format:", 1),
                  section("s2", "&lt;sup&gt;∗&lt;/sup&gt;corresponding author", 1), intro, technical)
        with patch("aliyun.chat_choice") as model:
            result = reading_outline(self.folder)
            self.assertEqual(result["sections"], [self.root, intro, technical])
            self.assertEqual(result["aliases"], {"s1": "document", "s2": "document"})
            model.assert_not_called()

    def test_review_filters_only_candidates_and_preserves_bookmarks_and_children(self):
        ambiguous = section("s1", "Questions about this manuscript", 1)
        ambiguous["blocks"] = [{"type": "text", "text": "Alice is the contact for requests."}]
        child = section("s2", "A. Main Method", 2, 2, "s1")
        grandchild = section("s3", "2.1.1 Assessment", 3, 3, "s2")
        bookmark = section("s4", "Contact networks", 2)
        self.save(ambiguous, child, grandchild, bookmark)
        (self.folder / "reading").mkdir()
        (self.folder / "reading/survey.json").write_text(json.dumps({"sections": [{**bookmark, "basis": "pdf_bookmark"}]}))
        answer = {"finish_reason": "stop", "message": {"content": '{"exclude":["s1","s2","s4","document","wrong-id"]}'}}
        with patch.dict("os.environ", {"ALIYUN_MODEL": "outline-test", "ALIYUN_API_KEY": "test"}), \
                patch("aliyun.chat_choice", return_value=answer) as model:
            result = reading_outline(self.folder)
            self.assertEqual(result, reading_outline(self.folder))
            model.assert_called_once()
            payload = json.loads(model.call_args.args[2])
            self.assertEqual([c["id"] for c in payload["candidates"]], ["s1"])
            self.assertIn("Alice", payload["candidates"][0]["following"])
        self.assertEqual(result["sections"], [self.root, {**child, "level": 1, "parent_id": "document"},
                                              {**grandchild, "level": 2}, bookmark])

    def test_orphaned_metadata_has_navigable_frontmatter_without_renumbering_children(self):
        orphan = section("metadata", "ACM Reference Format:", 1, level=0, parent=None)
        foot = section("foot", "*corresponding author", 1, level=1, parent="metadata")
        child = section("s2", "A. Main Method", 2, 2, "foot")
        grandchild = section("s3", "2.1.1 Assessment", 3, 3, "s2")
        independent = section("s4", "2 Results", 4, level=1, parent=None)
        for roots in ([], [self.root]):
            with self.subTest(existing_frontmatter=bool(roots)):
                data = {"title": "Survey", "sections": [*roots, orphan, foot, child, grandchild, independent]}
                (self.folder / "reader.json").write_text(json.dumps(data))
                result = reading_outline(self.folder)
                self.assertEqual(result["aliases"], {"metadata": "document", "foot": "document"})
                self.assertEqual(result["sections"], [self.root, {**child, "level": 1, "parent_id": "document"},
                                                      {**grandchild, "level": 2}, independent])

    def test_model_unavailable_keeps_ambiguous_title_with_a_retry_cooldown(self):
        heading = section("unknown", "Author Contributions to Scientific Communication", 1)
        self.save(heading)
        with patch.dict("os.environ", {"ALIYUN_MODEL": "failure-test", "ALIYUN_API_KEY": "test"}), \
                patch("reader_outline.monotonic", side_effect=[0, 5, 70]), \
                patch("aliyun.chat_choice", side_effect=[TimeoutError(), {"finish_reason": "stop",
                      "message": {"content": '{"exclude":[]}'}}]) as model:
            for _ in range(3):
                self.assertEqual(reading_outline(self.folder)["sections"], [self.root, heading])
            self.assertEqual(model.call_count, 2)
