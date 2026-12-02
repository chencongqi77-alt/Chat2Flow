import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from queue import Queue
from tempfile import TemporaryDirectory
from threading import Event
from time import monotonic, sleep
from unittest import TestCase
from unittest.mock import patch
from uuid import NAMESPACE_URL, uuid5

from catalog_jobs import CATALOG_COMMIT, CATALOG_NAMESPACE, WorkbenchStore


def reference(number, title, doi=None):
    entry = f"[{number}] Q. Smith, “{title},” 2020."
    return {"id": f"ref-{number}", "title": title, "entry": entry + (f" doi:{doi}" if doi else ""),
            "link_kind": "doi" if doi else "arxiv_search",
            "url": "https://doi.org/" + doi if doi else "https://arxiv.org/search/?query=example"}


def job(root, job_id, refs, **fields):
    folder = root / job_id
    folder.mkdir()
    (folder / "job.json").write_text(json.dumps({"id": job_id, "status": "ready", "stage": "ready",
                                                 "title": "Survey", "parser": "mineru", **fields}))
    (folder / "reader.json").write_text(json.dumps({"title": "Survey", "references": refs, "sections": []}))
    return folder


def wait_for_check(store, job_id, *, after=0):
    deadline = monotonic() + 5
    while monotonic() < deadline:
        check = store.get(job_id).get("link_check") or {}
        if check.get("checked_at", 0) > after:
            return check
        sleep(.01)
    raise AssertionError(store.get(job_id))


class AutomaticLinksTest(TestCase):
    def test_exhausted_job_only_queries_newly_usable_book_titles_once(self):
        raw = "[3] Q. Smith and A. Lee, A book on learning. 2001."
        repaired = "[4] Q. Smith, A second book on learning. 2004."
        rows = [dict(reference(3, raw), entry=raw),
                dict(reference(4, "A second book on learning"), entry=repaired),
                dict(reference(7, "unreadable"), entry="unreadable")]
        for row in rows:
            row["link_checks"] = {"crossref": "insufficient_metadata", "arxiv": "insufficient_metadata"}

        def lookup(reader, max_seconds):
            self.assertEqual([r["id"] for r in reader["references"]], ["ref-3", "ref-4"])
            self.assertLessEqual(max_seconds, 35)
            for row in reader["references"]:
                self.assertEqual(row["link_checks"], {})
                row["link_checks"]["crossref"] = "insufficient_metadata"
            return {"status": "partial", "remaining": 2}

        with (TemporaryDirectory() as tmp, patch.dict("os.environ", {"JAVACAM_ONLINE_PROCESSING": "1"}),
              patch("catalog_jobs.refresh_reference_links", side_effect=lookup) as calls):
            root = Path(tmp)
            target = job(root, "4" * 32, rows, source_sync={"revision": "old", "remote_done": True, "rounds": 4})
            store = WorkbenchStore(root, {})
            try:
                store.read_job(target.name)
                first = wait_for_check(store, target.name)
                self.assertEqual(first["remaining"], 3)
                self.assertNotIn("next_check_at", first)
                self.assertEqual(store.read_job(target.name)["link_check"], first)
                self.assertEqual(store.get(target.name)["source_sync"]["rounds"], 4)
                store.source_version = ("another-catalogue-revision",)
                store.read_job(target.name)
                later = wait_for_check(store, target.name, after=first["checked_at"])
                self.assertNotIn("next_check_at", later)
                calls.assert_called_once()
            finally:
                store.close()

    def test_offline_reuses_only_validated_public_sources_and_matches_across_ordinals(self):
        with TemporaryDirectory() as tmp, patch.dict("os.environ", {"JAVACAM_ONLINE_PROCESSING": "0"}):
            root = Path(tmp)
            public = "2002.10000"
            key = uuid5(NAMESPACE_URL, f"{CATALOG_NAMESPACE}#{public}").hex
            job(root, key, [reference(8, "A reusable paper", "10.1000/public")], paper_id=public, catalog_revision=CATALOG_COMMIT)
            job(root, "1" * 32, [reference(8, "Private-only entry", "10.1000/private")])
            target = job(root, "2" * 32, [reference(8, "Private-only entry"), reference(42, "A reusable paper")])
            with patch("catalog_jobs.publisher_sources") as publisher, patch("catalog_jobs.refresh_reference_links") as lookup:
                scheduled_maps = Queue()
                store = WorkbenchStore(root, {public: {}}, ensure_survey_map=scheduled_maps.put)
                try:
                    self.assertEqual({scheduled_maps.get(timeout=2) for _ in range(3)},
                                     {root / key, root / ("1" * 32), target})
                    store.read_job(target.name)
                    self.assertEqual(scheduled_maps.get(timeout=2), target)
                    first = wait_for_check(store, target.name)
                    self.assertEqual(first["remaining"], 1)
                    # Publishing newly resolved sources schedules a map refresh
                    # even when no one is polling or viewing the reader.
                    self.assertEqual(scheduled_maps.get(timeout=2), target)
                    refs = json.loads((target / "reader.json").read_text())["references"]
                    self.assertEqual((refs[0]["link_kind"], refs[1]["url"]), ("arxiv_search", "https://doi.org/10.1000/public"))
                    self.assertEqual(refs[1]["link_evidence"], "catalogue_title_author_year")
                    self.assertEqual(store.read_job(target.name)["link_check"]["checked_at"], first["checked_at"])
                    publisher.assert_not_called()
                    lookup.assert_not_called()
                finally:
                    store.close()

    def test_old_job_visit_deduplicates_lookup_and_recovers_bounded_backoff_on_restart(self):
        started, release = Event(), Event()
        def unfinished(reader, max_seconds):
            started.set()
            self.assertTrue(release.wait(2))
            reader["references"][0]["link_checks"] = {"arxiv": "timeout"}
            return {"status": "failed", "resolved": 0, "remaining": 1}

        with (TemporaryDirectory() as tmp, patch.dict("os.environ", {"JAVACAM_ONLINE_PROCESSING": "1"}),
              patch("catalog_jobs.LINK_RETRY_DELAYS", (.6,)), patch("catalog_jobs.publisher_sources", return_value=[]),
              patch("catalog_jobs.refresh_reference_links", side_effect=unfinished) as lookup):
            root = Path(tmp)
            target = job(root, "3" * 32, [reference(4, "An unresolved reference")])
            store = WorkbenchStore(root, {})
            try:
                with ThreadPoolExecutor(max_workers=6) as pool:
                    jobs = list(pool.map(store.read_job, [target.name] * 15))
                self.assertTrue(all(j["has_reader"] for j in jobs))
                self.assertTrue(started.wait(2))
                self.assertEqual(lookup.call_count, 1)
                release.set()
                first = wait_for_check(store, target.name)
                self.assertGreater(first["next_check_at"], first["checked_at"])
                self.assertEqual(store.read_job(target.name)["link_check"], first)
            finally:
                release.set()
                store.close()
            reopened = WorkbenchStore(root, {})
            try:
                last = wait_for_check(reopened, target.name, after=first["checked_at"])
                self.assertNotIn("next_check_at", last)
                self.assertEqual(lookup.call_count, 2)
                self.assertEqual(reopened.read_job(target.name)["link_check"], last)
                self.assertEqual(reopened.get(target.name)["source_sync"]["rounds"], 2)
            finally:
                reopened.close()
