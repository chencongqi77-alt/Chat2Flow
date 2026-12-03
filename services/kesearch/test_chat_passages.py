from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from chat_passages import ChatPassages
from exploration import table_passages as _table_passages


class ChatPassagesTest(unittest.TestCase):
    def test_only_verified_rows_with_physical_block_and_visible_cells(self):
        body = ('<table><tr><th>Method</th><th>Finding</th></tr>'
                '<tr><td rowspan="2">Method A</td><td>Filtering passages can lose supporting evidence.</td></tr>'
                '<tr><td>Filtering helps in the presence of unrelated content.</td></tr></table>')
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "cloud").mkdir()
            (folder / "reading").mkdir()
            archive = folder / "cloud/result.zip"
            with ZipFile(archive, "w") as z:
                z.writestr("layout.json", json.dumps([{"type":"table", "table_body":body, "page_idx":4}]))
            source = {"zip_sha256":sha256(archive.read_bytes()).hexdigest(), "content_list_member":"layout.json"}
            (folder / "reading/survey.json").write_text(json.dumps({"source":source}))
            block = {"kind":"table", "page":5, "block_index":0, "caption":"Comparison"}
            reader = {"sections":[{"id":"methods", "title":"Methods", "blocks":[block]}]}
            first, second = list(_table_passages(folder, reader, body))
            self.assertEqual(first[1]["page"], 5)
            self.assertEqual(first[2], "Method A | Filtering passages can lose supporting evidence.")
            self.assertEqual(first[3]["headers"], ["Method", "Finding"])
            self.assertIn(first[3]["sourceRow"], body)
            self.assertEqual(second[3]["headers"], [])  # Omitted cell belongs to the previous row.
            self.assertEqual(list(_table_passages(folder, reader, body.replace("Method A","Method B"))), [])
            block["page"] = 6
            self.assertEqual(list(_table_passages(folder, reader, body)), [])

    def test_retrieval_keeps_the_remedy_that_follows_a_matching_finding(self):
        problem = "Generative models may overlook evidence in the middle of a long context window."
        remedy = "To mitigate this issue, He et al. ask the system to repeat the question before answering."
        def paragraph(index, text):
            return {"type": "text", "text": text, "block_index": index, "page": 1}
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            reader = {"title": "Context survey", "pages": 1, "references": [], "sections": [
                {"id": "context", "title": "Context", "level": 1,
                 "blocks": [paragraph(0, problem), paragraph(1, remedy)]},
                {"id": "decoding", "title": "Decoding", "level": 1,
                 "blocks": [paragraph(2, "To address these limitations, sampling introduces diversity in output.")]}]}
            (folder / "reader.json").write_text(json.dumps(reader))
            material = ChatPassages(folder, json.loads((folder / "reader.json").read_text()))
            matches = material.search(["middle"])
            self.assertEqual([material.spans[key][1] for key in matches], [problem, remedy])
            matches = material.search(["repeat the question"])
            self.assertEqual([material.spans[key][1] for key in matches], [remedy, problem])

    def test_linked_remedy_survives_when_problem_is_below_first_eight_results(self):
        problem = "Relevant evidence in the middle of a long context can be underused during generation."
        remedy = "To mitigate this issue, the method rescales position indices before decoding."
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            def block(index, text):
                return {"type": "text", "page": 1, "block_index": index, "text": text}
            sections = [{"id": f"s{i}", "title": f"Section {i}", "level": 1, "blocks": [block(i, text)]}
                        for i, text in enumerate([
                            f"Study {i} retrieves evidence for comparison in an independent task."
                            for i in range(8)] + [problem])]
            sections[-1]["blocks"].append(block(9, remedy))
            (folder / "reader.json").write_text(json.dumps({"title": "Survey", "pages": 1, "sections": sections}))
            material = ChatPassages(folder, json.loads((folder / "reader.json").read_text()))
            passages = [material.spans[key][1] for key in material.search(["evidence"])]
            self.assertEqual(passages[8:], [problem, remedy])

    def test_related_evidence_from_another_section_ranks_ahead_of_same_section_repeats(self):
        first = "Retrieval quality depends on whether retrieved documents contain supporting evidence."
        second = "Retrieval can still fail when distinct documents contradict one another."
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            sections = [{"id": sid, "title": sid, "level": 1,
                         "blocks": [{"type": "text", "page": 1, "block_index": index, "text": text}
                                    for index, text in entries]}
                        for sid, entries in [("mechanisms", [(i, first) for i in range(8)]),
                                             ("limitations", [(8, second)])]]
            (folder / "reader.json").write_text(json.dumps({"title": "Survey", "pages": 1, "sections": sections}))
            material = ChatPassages(folder, json.loads((folder / "reader.json").read_text()))
            matches = material.search(["retrieval", "supporting evidence"])
            self.assertIn("limitations", [material.corpus.text[material.spans[key][0]]["sectionId"] for key in matches[:3]])

    def test_late_excerpt_preserves_which_method_the_original_paragraph_describes(self):
        opening = "Method A (Smith, 2020) verifies each sentence during generation."
        block = opening + " " + "Evidence is retrieved for the current sentence. " * 21 + "It then repairs the phrase."
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            source = {"type":"text", "text":block.strip(), "block_index":1, "page":1}
            section = {"id":"s", "title":"Methods", "level":1, "blocks":[source]}
            (folder / "reader.json").write_text(json.dumps({"title":"Survey", "pages":1, "sections":[section]}))
            material = ChatPassages(folder, json.loads((folder / "reader.json").read_text()))
            key = next(k for k, (_, quote) in material.spans.items() if quote.endswith("repairs the phrase."))
            self.assertEqual(material.context(key)["sourceLead"], opening)

    def test_split_span_preserves_immediately_preceding_method_at_same_location(self):
        opening = "Context consistency."
        earlier = "Shi et al. [1] proposed context-aware decoding, which changes the original output distribution."
        method = "To address this, Chang et al. [36] introduced a different dynamic algorithm that preserves diversity."
        quote = ("Specifically, the algorithm compares the two distributions each step and adapts the sampling "
                 "temperature according to the divergence.")
        padding = ("Evidence use differs across the studied settings. " * 14).strip()
        block = " ".join([opening, earlier, padding, method, quote])
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            source = {"type": "text", "text": block, "block_index": 7, "page": 2}
            section = {"id": "method", "title": "Methods", "level": 1, "blocks": [source]}
            (folder / "reader.json").write_text(json.dumps({"title": "Survey", "pages": 2, "sections": [section]}))
            (folder / "cloud").mkdir()
            markdown = folder / "cloud/full.md"
            markdown.write_text(block)
            material = ChatPassages(folder, json.loads((folder / "reader.json").read_text()))
            key = next(k for k, (_, text) in material.spans.items() if text == quote)
            context = material.context(key)
            self.assertEqual(context["sourceLead"], opening)
            self.assertTrue(context["sourceContext"].endswith(method))
            self.assertNotIn(earlier, context["sourceContext"])
            self.assertIn(context["sourceContext"] + " " + quote, block)

            markdown.write_text(block.replace(quote, "An intervening sentence in this export. " + quote))
            material = ChatPassages(folder, json.loads((folder / "reader.json").read_text()))
            key = next(k for k, (_, text) in material.spans.items() if text == quote)
            self.assertNotIn("sourceContext", material.context(key))
