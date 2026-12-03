import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
from time import monotonic, sleep
from unittest import TestCase
from unittest.mock import patch

from reference_metadata import publication_year
from research_evolution import research_evolution


def example_reader():
    refs = [
        {"id": "one", "number": 1, "title": "Learning vision", "entry": "Smith. Learning vision. 2020."},
        {"id": "two", "number": 2, "title": "Graph networks", "entry": "Doe. Graph networks. 2018."},
        {"id": "url", "entry": "https://example.org/dataset, 2021."},
        {"id": "resource", "year": 2022, "link_kind": "resource"},
        {"id": "undated", "title": "Measures 2012", "entry": 'Doe. "Measures 2012".'},
        {"id": "unused", "year": 1990, "title": "Uncited"},
    ]
    return {"pages": 7, "references": refs, "sections": [
        {"id": "intro", "title": "Introduction", "level": 1, "references": [
            {"id": "one", "quotes": [{"page": 200, "text": "outside the PDF"}]}]},
        {"id": "vision", "title": "Vision", "level": 1, "references": [
            {"id": "one", "number": 1, "quotes": [
                {"page": 4, "block_index": 4, "text": "overview"},
                {"page": 5, "block_index": 11, "text": "The results appear in [1]."}]}]},
        {"id": "graph", "title": "Graph methods", "level": 1, "references": [
            {"id": "two", "quotes": []}, {"id": "url"}, {"id": "resource"}, {"id": "undated"}]},
        {"id": "refs", "title": "References", "references": [{"id": "unused"}]},
    ]}


class ResearchEvolutionTest(TestCase):
    def test_publication_year_requires_unambiguous_bibliographic_evidence(self):
        cases = [
            ("Paper", "Smith. Paper. Proc., 2022, pp. 1234–2003.", 2022),
            ("Paper", "Smith. Paper, 1234–2003.", None),
            ("Paper", "Smith. Paper. arXiv:2005.14165v2, 2020.", 2020),
            ("Paper", "Smith. Paper. arXiv:2005.14165v2.", None),
            ("Paper", "Smith. Paper. doi:10.1145/2015.2006", None),
            ("Paper", "Smith. Paper. pp. 2012–2021. Retrieved on 14 April 2024.", None),
            ("Paper", "Smith. Paper. 2014, accessed March 2024.", 2014),
            ("Workshop 2018", "Smith. Workshop 2018. Proc., 2021.", 2021),
            ("SemEval 2018", "Smith. SemEval 2018.", None),
            ("Paper", "Smith. Paper. Journal 1999; conference 2001.", None),
            ("Paper", "Smith. Paper. Journal 2099.", None),
            ("", 'Smith (2018). "2012 in review".', 2018),
            ("", "Smith. Learning from 2005 examples.", None),
            ("", "Smith. Research at SemEval 2018. Proc., 2019.", 2019),
        ]
        for title, entry, year in cases:
            with self.subTest(entry=entry):
                self.assertEqual(publication_year({"entry": entry, "title": title}), year)
        self.assertIsNone(publication_year({"entry": "Smith. Paper. 2010.", "title": "Paper", "year": 2011}))

    def test_offline_groups_include_only_cited_dated_works_with_their_actual_location(self):
        with TemporaryDirectory() as tmp, patch("aliyun.fetch_bounded") as fetch:
            folder = Path(tmp)
            (folder / "reader.json").write_text(json.dumps(example_reader()))
            with patch.dict(os.environ, ALIYUN_API_KEY="private-document", ALIYUN_MODEL="fixture", JAVACAM_ONLINE_PROCESSING="1"):
                result = research_evolution(folder)
            with patch.dict(os.environ, ALIYUN_API_KEY="offline", ALIYUN_MODEL="fixture", JAVACAM_ONLINE_PROCESSING="0"):
                self.assertEqual(research_evolution(folder, True)["status"], "local")
            fetch.assert_not_called()
            self.assertEqual(result["status"], "local")
            self.assertEqual([w["id"] for w in result["works"]], ["two", "one"])
            self.assertEqual((result["resourceCount"], result["undatedCount"]), (2, 1))
            self.assertEqual({lane["label"] for lane in result["lanes"]}, {"视觉表征学习", "图表示学习"})
            self.assertEqual(result["undatedIds"], ["undated"])
            self.assertEqual(result["undatedWorks"][0]["sectionId"], "graph")
            self.assertIsNone(result["undatedWorks"][0]["year"])
            two, one = result["works"]
            self.assertIsNone(two["page"])
            self.assertEqual((one["sectionId"], one["sectionIds"], one["page"], one["blockIndex"], one["quote"]),
                             ("vision", ["intro", "vision"], 5, 11, "The results appear in [1]."))

    def test_public_labels_do_not_block_or_repeat_and_links_can_refresh_independently(self):
        started = Event()
        release = Event()
        def completion(request, **kwargs):
            body = json.loads(request.data)
            self.assertNotIn("store", body)
            self.assertNotIn("The results appear", str(body))
            records = json.loads(body["messages"][-1]["content"])
            ids = [record["id"] for record in records]
            self.assertTrue(all(set(record) == {"id", "hint", "titles"} for record in records))
            self.assertEqual(body["response_format"], {"type": "json_object"})
            started.set()
            self.assertTrue(release.wait(3))
            data = {"labels": ["知识蒸馏", "视觉方法"], "assignments": dict(zip(ids, [0, 1]))}
            return json.dumps({"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(data)}}]}).encode()

        with TemporaryDirectory() as tmp, patch.dict(os.environ, ALIYUN_API_KEY="fixture", ALIYUN_MODEL="fixture", JAVACAM_ONLINE_PROCESSING="1"), \
                patch("aliyun.fetch_bounded", side_effect=completion) as fetch:
            folder = Path(tmp)
            reader = example_reader()
            path = folder / "reader.json"
            path.write_text(json.dumps(reader))
            try:
                first = research_evolution(folder, True)
                self.assertEqual(first["status"], "labeling")
                self.assertTrue(started.wait(2))
                self.assertEqual(research_evolution(folder, True)["status"], "labeling")
                fetch.assert_called_once()
            finally:
                release.set()
            deadline = monotonic() + 2
            while monotonic() < deadline and research_evolution(folder, True)["status"] == "labeling":
                sleep(.01)
            ready = research_evolution(folder, True)
            self.assertEqual(ready["status"], "ready")
            self.assertEqual(len(ready["works"]), 2)
            self.assertEqual({lane["label"] for lane in ready["lanes"]}, {"图表示学习", "视觉方法"})
            reader["references"][0].update(url="https://example.org/paper", link_kind="publication")
            path.write_text(json.dumps(reader))
            cached = research_evolution(folder, True)
            self.assertEqual((cached["version"], cached["status"]), (first["version"], "ready"))
            self.assertEqual(cached["works"][1]["url"], "https://example.org/paper")
            fetch.assert_called_once()
            reader["references"][0]["entry"] = "Smith. Learning vision. 2021."
            path.write_text(json.dumps(reader))
            self.assertNotEqual(research_evolution(folder)["version"], ready["version"])

    def test_invalid_model_assignments_keep_local_topics_and_cool_down(self):
        invalid = {"labels": ["视觉论文"], "assignments": {"invented": 0}}
        response = json.dumps({"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(invalid)}}]})
        with TemporaryDirectory() as tmp, patch.dict(os.environ, ALIYUN_API_KEY="fixture", ALIYUN_MODEL="fixture", JAVACAM_ONLINE_PROCESSING="1"), \
                patch("aliyun.fetch_bounded", return_value=response) as fetch:
            folder = Path(tmp)
            (folder / "reader.json").write_text(json.dumps(example_reader()))
            research_evolution(folder, True)
            deadline = monotonic() + 2
            while monotonic() < deadline and research_evolution(folder, True)["status"] == "labeling":
                sleep(.01)
            self.assertEqual(research_evolution(folder, True)["status"], "local")
            fetch.assert_called_once()
