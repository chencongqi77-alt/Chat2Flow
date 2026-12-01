from unittest import TestCase
from types import SimpleNamespace

from survey_figure import _column_tree, _lines


class VectorFigureTest(TestCase):
    def test_only_a_single_vertical_title_left_of_the_tree_names_the_root(self):
        box = SimpleNamespace(left=0, top=100, width=100, height=100)
        cells = [("Actual root", 8, True), ("First branch", 21, False)]
        def extract(visitor_text):
            for label, x, vertical in cells:
                tm = (0, 1, -1, 0, x, 60) if vertical else (1, 0, 0, 1, x, 60)
                visitor_text(label, (1, 0, 0, 1, 0, 0), tm, None, 6)
        page = SimpleNamespace(rotation=0, cropbox=box, mediabox=box, extract_text=extract)
        self.assertEqual(_lines(page, (0,0,1000,1000))[1], "Actual root")
        cells.append(("Rotated legend", 70, True))
        self.assertIsNone(_lines(page, (0,0,1000,1000))[1])

    def test_papers_follow_printed_rows_and_ambiguous_layouts_are_skipped(self):
        figure = {"text": "Fig. 1. Taxonomy.", "page": 4, "sectionId": "s1", "blockIndex": 4, "kind": "figure"}
        references = {"references": [{"id": "r1", "number": 1}, {"id": "r2", "number": 2}]}
        lines = [(10, 94, 5, "Category A"), (45, 100, 5, "Method one"), (100, 100, 5, "Li [1]"),
                 (45, 88, 5, "Method two"), (100, 88, 5, "Smith [2]"), (10, 62, 5, "Category B"),
                 (45, 62, 5, "Method three"), (100, 62, 5, "Patel [3]")]
        nodes = _column_tree(lines, figure, references)
        self.assertEqual([n["label"] for n in nodes if n["parentId"] is None], ["Category A", "Category B"])
        self.assertEqual([p["referenceId"] for p in nodes[1]["papers"]], ["r1"])
        self.assertEqual(nodes[2]["papers"][0]["evidence"]["text"], "Method two · Smith [2]")
        self.assertEqual(nodes[-1]["papers"], [])
        legacy = {"sections":[{"references":[references["references"][0]]}],
                  "bibliography":[references["references"][1]]}
        self.assertEqual(_column_tree(lines, figure, legacy), nodes)
        legacy["bibliography"].append({"number":1, "id":"duplicate"})
        self.assertEqual(_column_tree(lines, figure, legacy)[1]["papers"], [])
        lines[2] = (100, 90, 5, "Li [1]")
        self.assertEqual(_column_tree(lines, figure, references), [])
