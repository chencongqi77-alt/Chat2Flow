import copy
from pathlib import Path
import runpy
import unittest

checks = runpy.run_path(str(Path(__file__).with_name("test-upgrade.py")))


class RestoreEvidenceTest(unittest.TestCase):
    state = {"job":"demo","version":"edition","notebook":{"title":"测试","body":{"text":"第二版"},"links":["目标"]}}

    def test_stale_body_is_detected(self):
        with self.assertRaises(AssertionError):
            checks["check_notebook"]({"documentVersion":"edition","revision":2,"body":{"text":"第一版"}},self.state)

    def test_wrong_edition_is_detected(self):
        with self.assertRaises(AssertionError):
            checks["check_notebook"]({"documentVersion":"old","revision":2,"body":self.state["notebook"]["body"]},self.state)

    def test_lost_or_duplicate_links_are_detected(self):
        valid = {"job":"demo","version":"edition","title":"测试","outgoing":'["目标"]'}
        checks["check_links"]([valid],self.state)
        for rows in ([], [valid,copy.copy(valid)], [{**valid, "outgoing":"[]"}]):
            with self.subTest(rows=rows), self.assertRaises(AssertionError):
                checks["check_links"](rows,self.state)
