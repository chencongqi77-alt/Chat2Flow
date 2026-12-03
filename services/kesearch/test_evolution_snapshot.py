from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import patch

from evolution_snapshot import (SnapshotCancelled, SnapshotIncomplete, build_evolution_snapshot,
                                prepare_evolution, read_evolution_progress, read_evolution_snapshot)
from milestone_notes import milestone_notes


def paper(ref, *, year=None, kind="text"):
    return {"referenceId": ref, "title": ref, "year": year, "evidence": {
        "kind": kind, "page": 5, "blockIndex": 2, "sectionId": "methods",
        "text": "This method compares relation tuples in generated summaries."}}


def survey(*papers):
    return {"status": "ready", "title": "Survey", "nodes": [
        {"id": "root", "label": "Evaluation", "parentId": None, "papers": list(papers)}]}


def response(items):
    return {"finish_reason": "stop", "message": {"content": json.dumps({"items": list(items)})}}


def valid(rid):
    return {"id": rid, "headline": "用关系元组核对摘要", "text": "这项工作比较生成摘要中的关系元组。", "source": 1,
            "quote": "compares relation tuples in generated summaries"}


def ids(packet):
    return [p["id"] for p in json.loads(packet)["papers"]]


class EvolutionSnapshotTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        config = patch("aliyun.configured", return_value=True)
        self.configured = config.start()
        self.addCleanup(config.stop)

    def test_all_mapped_papers_including_internal_and_undated_sources(self):
        data = survey(paper("known", year=2010), paper("url"))
        data["nodes"].extend([
            {"id": "leaf", "label": "Method", "parentId": "root",
             "papers": [paper("known"), paper("unnumbered"), paper("figure", kind="figure")]},
            {"id": "dangling", "label": "Not in tree", "parentId": "missing", "papers": [paper("loose")]},
        ])
        args = prepare_evolution(self.folder, data, resource_ids=["url"])
        self.assertEqual(set(args.reference_ids), {"known", "unnumbered", "figure"})
        def answer(_model, _instruction, payload, **_):
            return response(valid(r) if r == "known" else {"id": r, "status": "insufficient"} for r in ids(payload))
        with patch("aliyun.chat_choice", side_effect=answer) as ask:
            result = build_evolution_snapshot(self.folder, args)
            self.assertEqual(set(result["notes"]), {"known"})
            self.assertEqual(result["notes"]["known"]["source"]["blockIndex"], 2)
            self.assertEqual(result["sourceOnly"], {"unnumbered": "insufficient", "figure": "no-evidence"})
            self.assertEqual(result["progress"], {"total": 3, "processed": 3, "explained": 1, "sourceOnly": 2})
            self.assertEqual(build_evolution_snapshot(self.folder, args), result)
            self.assertEqual(read_evolution_snapshot(self.folder, args.version), result)
            ask.assert_called_once()

    def test_old_validated_checkpoints_and_partial_batches_resume_only_missing(self):
        data = survey(*(paper(r) for r in ("a", "b", "c")))
        source = prepare_evolution(self.folder, data)
        seen = []
        def reply(_model, _instruction, payload, **_):
            requested = ids(payload)
            seen.append(requested)
            return response(valid(r) if r != "c" else {**valid(r), "quote": "a completely unrelated original passage"}
                            for r in requested)
        progress = []
        with patch("aliyun.chat_choice", side_effect=reply):
            milestone_notes(self.folder, data, ["a"])
            with self.assertRaises(SnapshotIncomplete) as fail:
                build_evolution_snapshot(self.folder, source, on_progress=lambda count: progress.append(count["processed"]))
        self.assertEqual(seen, [["a"], ["b", "c"], ["c"], ["c"]])
        self.assertEqual(fail.exception.reasons, {"c": "unverified-response"})
        self.assertEqual(progress, sorted(progress))
        self.assertEqual(fail.exception.progress["processed"], 2)
        self.assertEqual(read_evolution_progress(self.folder, source.version)["status"], "failed")
        self.assertIsNone(read_evolution_snapshot(self.folder, source.version))
        with patch("aliyun.chat_choice", return_value=response([valid("c")])) as ask:
            result = build_evolution_snapshot(self.folder, prepare_evolution(self.folder, data))
            self.assertEqual(ids(ask.call_args.args[2]), ["c"])
            self.assertEqual(set(result["notes"]), {"a", "b", "c"})

    def test_provider_failure_is_not_cached_as_insufficient(self):
        data = survey(paper("a"))
        source = prepare_evolution(self.folder, data)
        with patch("aliyun.chat_choice", side_effect=TimeoutError) as interrupted:
            with self.assertRaises(SnapshotIncomplete) as fail:
                build_evolution_snapshot(self.folder, source)
            interrupted.assert_called_once()
        self.assertEqual(fail.exception.reasons, {"a": "provider-error"})
        self.assertIsNone(read_evolution_snapshot(self.folder, source.version))
        with patch("aliyun.chat_choice", return_value=response([valid("a")])):
            self.assertEqual(set(build_evolution_snapshot(self.folder, source)["notes"]), {"a"})

    def test_duplicate_builds_wait_for_atomic_complete_publication(self):
        data = survey(paper("a"))
        source = prepare_evolution(self.folder, data)
        entered, release = Event(), Event()
        def reply(*_args, **_kwargs):
            entered.set()
            self.assertTrue(release.wait(3))
            return response([valid("a")])
        with patch("aliyun.chat_choice", side_effect=reply) as ask, ThreadPoolExecutor(max_workers=2) as workers:
            one = workers.submit(build_evolution_snapshot, self.folder, source)
            self.assertTrue(entered.wait(2))
            two = workers.submit(build_evolution_snapshot, self.folder, source)
            self.assertIsNone(read_evolution_snapshot(self.folder, source.version))
            self.assertEqual(read_evolution_progress(self.folder, source.version)["progress"]["processed"], 0)
            release.set()
            self.assertEqual(one.result(3), two.result(3))
            ask.assert_called_once()

    def test_cancelled_publication_keeps_checkpoint(self):
        data = survey(paper("a"))
        source = prepare_evolution(self.folder, data)
        stop = Event()
        def progress(count):
            if count["processed"]:
                stop.set()
        with patch("aliyun.chat_choice", return_value=response([valid("a")])) as ask:
            with self.assertRaises(SnapshotCancelled):
                build_evolution_snapshot(self.folder, source, on_progress=progress, cancelled=stop.is_set)
            self.assertIsNone(read_evolution_snapshot(self.folder, source.version))
            self.assertEqual(build_evolution_snapshot(self.folder, source)["progress"]["explained"], 1)
            ask.assert_called_once()

    def test_version_tracks_sources_years_recipe_but_not_incidental_timestamps(self):
        data = survey(paper("a", year=2009))
        source = prepare_evolution(self.folder, data, "map-generation")
        self.assertEqual(prepare_evolution(self.folder, {**data, "updatedAt": 10}, "map-generation").version, source.version)
        self.assertNotEqual(prepare_evolution(self.folder, data, "changed-map").version, source.version)
        newer = deepcopy(data)
        newer["nodes"][0]["papers"][0]["year"] = 2010
        self.assertNotEqual(prepare_evolution(self.folder, newer, "map-generation").version, source.version)
        data["nodes"][0]["papers"][0]["evidence"]["blockIndex"] = 3
        self.assertEqual(source.records["a"]["sources"][0]["source"]["blockIndex"], 2)
        self.assertNotEqual(prepare_evolution(self.folder, data, "map-generation").version, source.version)
        self.configured.return_value = False
        offline = prepare_evolution(self.folder, data, "map-generation")
        with patch("aliyun.chat_choice") as ask:
            result = build_evolution_snapshot(self.folder, offline)
            self.assertEqual(result["sourceOnly"], {"a": "model-unavailable"})
            self.assertEqual(result["progress"]["processed"], 1)
            ask.assert_not_called()

    def test_empty_eligible_set_and_invalid_ready_file(self):
        empty = prepare_evolution(self.folder, survey())
        self.assertEqual(build_evolution_snapshot(self.folder, empty)["progress"]["total"], 0)
        path = self.folder / "reading" / "evolution-snapshots" / (empty.version + ".json")
        envelope = json.loads(path.read_text())
        envelope["snapshot"]["notes"]["foreign"] = valid("foreign")
        path.write_text(json.dumps(envelope))
        self.assertIsNone(read_evolution_snapshot(self.folder, empty.version))
        self.assertEqual(build_evolution_snapshot(self.folder, empty)["notes"], {})
