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


class SectionFigureTest(TestCase):
    def setUp(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory

        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        (self.folder / "source.pdf").touch()
        self.caption = "Figure 1: Taxonomy of indexing systems."
        self.figure = {"sectionId": "s", "blockIndex": 4, "page": 2, "kind": "figure", "text": self.caption}
        self.diagram = ("IndexingSystems\nStorage§2.1\nVector storage§2.1.1\nSketch (Lee et al., 2023)"
                        "Map (Lee et al., 2023)Sketch (Lee et al., 2023)\n"
                        "Retrieval§3\nRerank (Yu et al., 2022)\n" + self.caption)
        self.reader = {"title": "Indexing Systems", "references": [
            {"id": "r1", "entry": "Ada Lee. 2023. Search one.", "title": "Search one"},
            {"id": "r2", "entry": "Bill Yu. 2022. Search two.", "title": "Search two"},
            {"id": "r3", "entry": "Bill Yu. 2022. Search three.", "title": "Search three"}]}

    def test_section_cells_resolve_references_and_preserve_unresolved_printed_examples(self):
        from unittest.mock import patch
        from survey_figure import section_figure_tree

        with patch("survey_figure._page_text", return_value=self.diagram):
            nodes, root = section_figure_tree(self.folder, self.figure, self.reader)
            empty_bib, _ = section_figure_tree(self.folder, self.figure, {"title": "Indexing Systems"})
        self.assertEqual(root, "Indexing Systems")
        self.assertEqual([n["parentId"] for n in nodes], [None, nodes[0]["id"], None])
        self.assertEqual([p["referenceId"] for p in nodes[1]["papers"]], ["r1"])
        self.assertEqual(nodes[1]["papers"][0]["methodLabel"], "Sketch / Map")
        self.assertEqual(nodes[2]["papers"], [])
        self.assertEqual(nodes[2]["evidence"][-1], {**self.figure, "text": "Rerank (Yu et al., 2022)"})
        self.assertEqual([n["id"] for n in empty_bib], [n["id"] for n in nodes])

    def test_mixed_pdf_uses_text_caption_and_rejects_an_in_prose_figure_reference(self):
        from unittest.mock import patch
        from survey_map import _figure_tree

        local = {**self.figure, "text": "Figure 2: Taxonomy of memory allocation.", "blockIndex": 3}
        self.reader["sections"] = [{"id": "s", "blocks": [
            {"type": "text", "page": 2, "block_index": 10, "text": "See Figure 4: taxonomy details."},
            {"type": "text", "page": 2, "block_index": 11, "text": self.caption}]}]
        corpus = SimpleNamespace(figures=[local], images={}, text={})
        with patch("survey_figure._page_text", return_value=self.diagram):
            nodes, anchor, root, image = _figure_tree(self.folder, self.reader, corpus, None)
        self.assertEqual(len(nodes), 3)
        self.assertEqual(anchor["blockIndex"], 11)
        self.assertEqual(root, "Indexing Systems")
        self.assertIsNone(image)

    def test_raster_transcription_needs_an_independent_check_and_valid_parent_indices(self):
        from unittest.mock import patch
        from survey_map import _figure_tree

        figure = {**self.figure, "text": "Figure 1: Taxonomy of this survey."}
        image = self.folder / "diagram.png"
        image.touch()
        corpus = SimpleNamespace(figures=[figure], text={"s": figure}, images={"s": image})
        nodes = [{"parent": None, "label": "Indexes"},
                 {"parent": 0, "label": "Vectors",
                  "examples": [["Sketch", "(Lee et al., 2023)"], ["Map", "(Lee et al., 2023)"],
                               ["Map", "(Lee et al., 2023)"], ["Unlinked", "(Yu et al., 2022)"]]}]
        draft = {"root": "Indexing Systems", "nodes": nodes}
        with patch("survey_figure._page_text", return_value=""):
            with patch("survey_map._ask", side_effect=[draft, {"faithful": True}]) as ask:
                result, _, _, path = _figure_tree(self.folder, self.reader, corpus, "model")
            self.assertEqual(path, image)
            self.assertEqual(ask.call_count, 2)
            self.assertEqual(result[1]["papers"][0]["methodLabel"], "Sketch / Map")
            self.assertEqual(len(result[1]["papers"]), 1)
            self.assertEqual(result[1]["evidence"][-1]["text"], "Unlinked (Yu et al., 2022)")
            with patch("survey_map._ask", side_effect=[draft, {"faithful": False}]):
                self.assertEqual(_figure_tree(self.folder, self.reader, corpus, "model")[0], [])
            nodes[0]["parent"] = 1
            with patch("survey_map._ask", return_value=draft) as ask:
                self.assertEqual(_figure_tree(self.folder, self.reader, corpus, "model")[0], [])
                self.assertEqual(ask.call_count, 1)
