from pathlib import Path
import json
from tempfile import TemporaryDirectory
from threading import Event
from time import monotonic, sleep
from unittest import TestCase
from unittest.mock import patch

from survey_map import Sources, _reading_notes
from survey_map_jobs import READING_RECIPE, SurveyMapJobs, _link_version, _source_version


class SurveyMapJobsTest(TestCase):
    def test_retry_reuses_notes_for_the_same_model_and_source(self):
        with TemporaryDirectory() as tmp, patch("survey_map._read_notes", return_value=[{"src": "s0"}]) as read:
            folder = Path(tmp)
            blocks = [{"type": "text", "page": 1, "block_index": 0, "text": "Document vectors"},
                      {"type": "text", "page": 1, "block_index": 1, "text": "Keywords: encoding"}]
            corpus = Sources(folder, {"sections": [{"id": "s", "title": "Search", "blocks": blocks}]})
            (folder / "survey-map-notes.json").write_text(json.dumps(
                {"sourceVersion": "v1", "model": "A", "notes": [{"src": "s1"}]}))
            for version, model in [("v1", "A"), ("v1", "A"), ("v1", "B"), ("v2", "B")]:
                self.assertEqual(_reading_notes(folder, corpus, model, "Survey", version), [{"src": "s0"}])
            self.assertEqual(read.call_count, 3)

    def wait_for_result(self, jobs, folder):
        deadline = monotonic() + 3
        while monotonic() < deadline:
            state = jobs.view(folder)
            if state["status"] != "building":
                return state
            sleep(.005)
        self.fail("survey map generation did not finish")

    def test_single_agent_result_survives_restart_and_link_refresh(self):
        with TemporaryDirectory() as tmp, patch.dict("os.environ", {"ALIYUN_API_KEY": "test", "ALIYUN_MODEL": "model"}):
            folder = Path(tmp)
            path = folder / "reader.json"
            path.write_text('{"title":"original"}')
            release, started = Event(), Event()
            calls = []

            def build(folder, model=None, source_version=None):
                if model:
                    calls.append(model)
                    started.set()
                    release.wait(4)
                return {"title": "concepts", "nodes": [], "figures": []}

            jobs = SurveyMapJobs()
            with patch("survey_map_jobs.build_survey_map", side_effect=build):
                self.assertEqual(jobs.view(folder)["mode"], "extractive")
                self.assertEqual(jobs.view(folder, start=True)["status"], "building")
                self.assertTrue(started.wait(2))
                self.assertEqual(jobs.view(folder, start=True)["status"], "building")
                path.write_text('{"title":"original","summary":{"text":"update"}}')
                release.set()
                jobs.close()
                self.assertEqual(calls, ["model"])
                fresh = SurveyMapJobs()
                try:
                    self.assertEqual(fresh.view(folder)["mode"], "agent")
                    path.write_text('{"title":"replacement"}')
                    self.assertEqual(fresh.view(folder)["mode"], "extractive")
                finally:
                    fresh.close()

    def test_failure_keeps_extract_and_allows_retry(self):
        with TemporaryDirectory() as tmp, patch.dict("os.environ", {"ALIYUN_API_KEY": "test", "ALIYUN_MODEL": "fixture"}):
            folder = Path(tmp)
            (folder / "reader.json").write_text(json.dumps({"sections": []}))
            jobs = SurveyMapJobs()
            calls = []

            def build(folder, model=None, source_version=None):
                if model:
                    calls.append(model)
                    if len(calls) == 1:
                        raise RuntimeError("private provider details")
                return {"title": "test", "nodes": [], "figures": []}

            with patch("survey_map_jobs.build_survey_map", side_effect=build):
                try:
                    jobs.view(folder, start=True)
                    failed = self.wait_for_result(jobs, folder)
                    self.assertEqual((failed["status"], failed["mode"]), ("failed", "extractive"))
                    self.assertNotIn("private", failed["message"])
                    jobs.view(folder, start=True)
                    self.assertEqual(self.wait_for_result(jobs, folder)["mode"], "agent")
                finally:
                    jobs.close()

    def test_open_without_model_returns_local_map(self):
        with TemporaryDirectory() as tmp, patch.dict("os.environ", {"ALIYUN_API_KEY": ""}):
            folder = Path(tmp)
            (folder / "reader.json").write_text('{"sections":[]}')
            jobs = SurveyMapJobs()
            try:
                view = jobs.view(folder, start=True)
                self.assertEqual((view["status"], view["mode"], view["canRefine"]), ("ready", "extractive", False))
            finally:
                jobs.close()

    def test_model_review_failure_on_papers_preserves_tree_and_retries_literature_only(self):
        with TemporaryDirectory() as tmp, patch.dict("os.environ", {"ALIYUN_API_KEY": "test", "ALIYUN_MODEL": "model"}):
            folder = Path(tmp)
            (folder / "reader.json").write_text('{"sections":[]}')
            base = {"title": "Survey", "nodes": [], "figures": []}
            calls = []
            def expand(folder, tree, model=None):
                if model:
                    calls.append(model)
                failed = model is not None and len(calls) == 1
                return {**tree, "expansion": {"retryable": failed, "reviewFailed": failed}}
            jobs = SurveyMapJobs()
            with patch("survey_map_jobs.build_survey_map", return_value=base) as build, \
                 patch("survey_map_jobs.expand_survey_map", side_effect=expand):
                try:
                    jobs.view(folder, start=True)
                    failed = self.wait_for_result(jobs, folder)
                    self.assertEqual((failed["mode"],failed["stage"],failed["status"]), ("agent","literature","failed"))
                    self.assertTrue(failed["canRefine"])
                    jobs.view(folder, start=True)
                    ready = self.wait_for_result(jobs, folder)
                    self.assertEqual((ready["mode"], ready["status"], ready["canRefine"]), ("agent","ready",False))
                    self.assertEqual(calls, ["model","model"])
                    self.assertEqual(sum(bool(c.kwargs.get("model")) for c in build.call_args_list), 1)
                finally:
                    jobs.close()

    def test_endpoint_and_vision_model_invalidate_reading_checkpoints(self):
        with TemporaryDirectory() as tmp, patch.dict("os.environ", {"ALIYUN_BASE_URL": "https://example.test/v1",
                "ALIYUN_MODEL": "text", "ALIYUN_FIGURE_MODEL": "vision"}):
            folder = Path(tmp)
            original = _source_version(folder)
            notes = _source_version(folder, READING_RECIPE)
            with patch("survey_map_jobs.TREE_RECIPE", "different organization prompt"):
                self.assertNotEqual(_source_version(folder), original)
                self.assertEqual(_source_version(folder, READING_RECIPE), notes)
            with patch.dict("os.environ", {"ALIYUN_BASE_URL": "https://example.test/v1/chat/completions/"}):
                self.assertEqual(_source_version(folder), original)
            for changes in ({"ALIYUN_BASE_URL": "https://other.test/v1"}, {"ALIYUN_MODEL": "new"},
                            {"ALIYUN_FIGURE_MODEL": "new-vision"}):
                with patch.dict("os.environ", changes):
                    self.assertNotEqual(_source_version(folder), original)
                    self.assertNotEqual(_source_version(folder, READING_RECIPE), notes)

    def test_new_reference_url_reopens_papers_and_reuses_survey_tree(self):
        with TemporaryDirectory() as tmp, patch.dict("os.environ", {"ALIYUN_API_KEY":"test", "ALIYUN_MODEL":"fixture"}):
            folder = Path(tmp)
            path = folder / "reader.json"
            ref = {"id":"r1", "title":"Example research finding", "entry":"Example research finding"}
            path.write_text(json.dumps({"references":[ref]}))
            base = {"title":"survey", "nodes":[], "figures":[]}
            jobs = SurveyMapJobs()
            with patch("survey_map_jobs.build_survey_map", return_value=base) as reading, \
                 patch("survey_map_jobs.expand_survey_map", return_value=base) as papers:
                try:
                    jobs.view(folder, start=True)
                    self.wait_for_result(jobs, folder)
                    ref["url"] = "https://arxiv.org/abs/2109.07958"
                    path.write_text(json.dumps({"references":[ref]}))
                    jobs.view(folder, start=True)
                    self.wait_for_result(jobs, folder)
                    ref["year"] = 2021
                    path.write_text(json.dumps({"references":[ref]}))
                    jobs.view(folder, start=True)
                    self.wait_for_result(jobs, folder)
                    self.assertEqual(sum(bool(c.kwargs.get("model")) for c in papers.call_args_list), 3)
                    self.assertEqual(sum(bool(c.kwargs.get("model")) for c in reading.call_args_list), 1)
                finally:
                    jobs.close()

    def test_stale_checkpoints_do_not_appear_in_the_preview(self):
        with TemporaryDirectory() as tmp, patch.dict("os.environ", {"ALIYUN_MODEL": "test", "ALIYUN_API_KEY": ""}):
            folder = Path(tmp)
            (folder / "reader.json").write_text('{"title":"Current survey","sections":[]}')
            stale = {"sourceVersion": "superseded", "model": "test", "linkVersion": _link_version(folder),
                     "map": {"title": "Old survey", "structure": "author-figure", "nodes": []}}
            for name in ("survey-map.json", "survey-map-expanded.json"):
                (folder / name).write_text(json.dumps(stale))
            jobs = SurveyMapJobs()
            try:
                view = jobs.view(folder)
                self.assertEqual((view["mode"], view["title"]), ("extractive", "Current survey"))
            finally:
                jobs.close()

    def test_offline_preview_refreshes_paper_metadata_on_the_saved_tree(self):
        with TemporaryDirectory() as tmp, patch.dict("os.environ", {"ALIYUN_MODEL": "test", "ALIYUN_API_KEY": ""}):
            folder = Path(tmp)
            reader_path = folder / "reader.json"
            ref = {"id":"r1", "number":1, "title":"First title", "year":2019}
            reader = {"sections":[], "references":[ref]}
            reader_path.write_text(json.dumps(reader))
            ev = {"kind":"figure", "text":"Method · Lin [1]", "page":1, "sectionId":"s", "blockIndex":2}
            node = {"id":"author-method", "label":"CHATGPT AND LLM APPLICATIONS", "parentId":None, "evidence":[ev],
                    "papers":[{"referenceId":"r1", "evidence":ev}]}
            tree = {"title":"A Survey of LLM APPLICATIONS", "structure":"author-figure", "nodes":[node]}
            checkpoint = {"sourceVersion":_source_version(folder), "model":"test", "map":tree}
            (folder / "survey-map.json").write_text(json.dumps(checkpoint))
            jobs = SurveyMapJobs()
            with patch("survey_map_jobs.build_survey_map", return_value=tree) as rebuild:
                try:
                    view = jobs.view(folder)
                    self.assertEqual(view["rootLabel"], "LLM Applications")
                    self.assertEqual(view["title"], tree["title"])
                    self.assertEqual(view["nodes"][0]["papers"][0]["year"], 2019)
                    ref.update(title="Corrected title", year=2020)
                    reader_path.write_text(json.dumps(reader))
                    result = jobs.view(folder, start=True)["nodes"][0]
                    self.assertEqual(result["id"], "author-method")
                    self.assertEqual(result["label"], "ChatGPT and LLM Applications")
                    self.assertEqual(result["evidence"], [ev])
                    self.assertEqual((result["papers"][0]["title"], result["papers"][0]["year"]),
                                     ("Corrected title", 2020))
                    rebuild.assert_not_called()
                finally:
                    jobs.close()

    def test_link_refresh_during_tree_reading_shares_the_running_job(self):
        with TemporaryDirectory() as tmp, patch.dict("os.environ", {"ALIYUN_MODEL":"model", "ALIYUN_API_KEY":"test"}):
            folder = Path(tmp)
            path = folder / "reader.json"
            ref = {"id":"r1", "title":"Study"}
            path.write_text(json.dumps({"references":[ref]}))
            started, release = Event(), Event()

            def build(folder, model=None, source_version=None):
                if model:
                    started.set()
                    release.wait(3)
                return {"title":"Survey", "nodes":[]}

            jobs = SurveyMapJobs()
            with patch("survey_map_jobs.build_survey_map", side_effect=build) as reading:
                try:
                    jobs.view(folder, start=True)
                    self.assertTrue(started.wait(2))
                    ref["url"] = "https://arxiv.org/abs/2109.07958"
                    path.write_text(json.dumps({"references":[ref]}))
                    self.assertEqual(jobs.view(folder, start=True)["status"], "building")
                    release.set()
                    self.assertFalse(self.wait_for_result(jobs, folder)["canRefine"])
                    self.assertEqual(sum(bool(call.kwargs.get("model")) for call in reading.call_args_list), 1)
                finally:
                    release.set()
                    jobs.close()
