import tempfile
import unittest
from pathlib import Path
from threading import Event
from types import SimpleNamespace
from unittest.mock import patch

from evolution_jobs import EvolutionSnapshotJobs
from evolution_snapshot import SnapshotIncomplete


class EvolutionJobsTests(unittest.TestCase):
    def test_failed_batch_retries_in_background_and_never_exposes_partial_notes(self):
        survey = {"status": "ready", "mapVersion": "taxonomy-v1"}
        incomplete = {"total": 2, "processed": 1, "explained": 1, "sourceOnly": 0}
        complete = {**incomplete, "processed": 2, "sourceOnly": 1}
        version = "a" * 64
        final = {"status": "ready", "version": version, "progress": complete,
                 "notes": {"ref-a": {"headline": "核验摘要中的事实"}}, "sourceOnly": {"ref-b": "no-evidence"}}

        def fail_once(folder, inputs, **kwargs):
            raise SnapshotIncomplete(incomplete, {"ref-b": "provider-error"})

        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            with patch("evolution_jobs.research_evolution", return_value={}), \
                    patch("evolution_jobs.prepare_evolution", return_value=SimpleNamespace(version=version)), \
                    patch("evolution_jobs.read_evolution_progress", return_value=None):
                first = EvolutionSnapshotJobs()
                try:
                    with patch("evolution_jobs.build_evolution_snapshot", side_effect=fail_once):
                        self.assertEqual(first.view(folder, survey)["status"], "building")
                        first.pool.submit(lambda: None).result(timeout=3)
                    failed = first.view(folder, survey)
                    self.assertEqual(failed["status"], "failed")
                    self.assertEqual(failed["progress"], incomplete)
                    self.assertNotIn("notes", failed)
                finally:
                    first.close()

                started, release = Event(), Event()

                def finish(folder, inputs, *, on_progress, cancelled):
                    on_progress(incomplete)
                    started.set()
                    self.assertTrue(release.wait(3))
                    self.assertFalse(cancelled())
                    return final

                second = EvolutionSnapshotJobs()
                try:
                    with patch("evolution_jobs.build_evolution_snapshot", side_effect=finish) as build, \
                            patch("evolution_jobs.read_evolution_snapshot", return_value=final):
                        self.assertEqual(second.view(folder, survey)["status"], "failed")
                        self.assertEqual(second.view(folder, survey, retry=True)["status"], "building")
                        self.assertTrue(started.wait(3))
                        for _ in range(3):
                            pending = second.view(folder, survey)
                            self.assertEqual(pending["status"], "building")
                            self.assertNotIn("notes", pending)
                        release.set()
                        second.pool.submit(lambda: None).result(timeout=3)
                        self.assertEqual(second.view(folder, survey), {**final, "mapVersion": "taxonomy-v1"})
                        build.assert_called_once()
                finally:
                    release.set()
                    second.close()
