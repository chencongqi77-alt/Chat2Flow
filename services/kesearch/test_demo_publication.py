import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from architecture_reading import architecture_reading
from evolution_jobs import EvolutionSnapshotJobs
from survey_map_jobs import SurveyMapJobs


class DemoPublicationTest(TestCase):
    def test_no_key_restart_and_retry_use_the_same_published_views(self):
        survey = {"status": "ready", "mapVersion": "test-map", "title": "Demo", "nodes": [], "figures": []}
        evolution = {"status": "ready", "mapVersion": "test-map", "notes": {}, "sourceOnly": {}}
        note = {"status": "ready", "text": "归档的解读", "sources": []}
        with TemporaryDirectory() as tmp, patch.dict("os.environ", {"ALIYUN_API_KEY": ""}):
            folder = Path(tmp)
            demo = folder / "demo"
            demo.mkdir()
            for filename, data in (("survey-map", survey), ("evolution-notes", evolution),
                                   ("architecture", {"[null,null]": note})):
                (demo / (filename + ".json")).write_text(json.dumps(data))
            for _ in range(2):
                maps, notes = SurveyMapJobs(), EvolutionSnapshotJobs()
                try:
                    maps.ensure(folder, retry=True)
                    self.assertEqual(maps.view(folder, start=True), survey)
                    self.assertEqual(notes.view(folder, survey, retry=True), evolution)
                    self.assertEqual(architecture_reading(folder, survey), note)
                    self.assertFalse(maps.running or notes.running)
                    self.assertEqual(architecture_reading(folder, survey, "missing")["reason"], "invalid-scope")
                finally:
                    maps.close()
                    notes.close()
