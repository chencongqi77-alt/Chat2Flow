from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from chat2survey import draft
from report_evidence import SurveyMaterial, _table_passages


class ReportEvidenceTest(unittest.TestCase):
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
            material = SurveyMaterial(folder, {})
            matches = material.search({"terms": ["middle"], "nodes": []})
            self.assertEqual([material.passage(key)["text"] for key in matches], [problem, remedy])
            self.assertEqual(material.passage(matches[0])["followingPassage"], matches[1])
            self.assertEqual(material.passage(matches[1])["priorPassages"], matches[:1])
            matches = material.search({"terms": ["repeat the question"], "nodes": []})
            self.assertEqual([material.passage(key)["text"] for key in matches], [remedy, problem])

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
            material = SurveyMaterial(folder, {})
            passages = [material.passage(key) for key in material.search({"terms": ["evidence"], "nodes": []})]
            self.assertEqual([item["text"] for item in passages[8:]], [problem, remedy])

    def test_map_points_to_grounded_text_even_when_its_label_differs_from_the_question(self):
        original = "The verifier separates each generated sentence into independently checkable claims."
        neighbor = "Another approach adjusts the sampling probabilities before producing tokens."
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            blocks = [{"type": "text", "page": 2, "block_index": i, "text": text}
                      for i, text in enumerate([neighbor, original])]
            section = {"id": "method", "title": "Methods", "level": 1, "blocks": blocks}
            (folder / "reader.json").write_text(json.dumps({"title": "Survey", "pages": 2, "sections": [section]}))
            evidence = [{"sectionId": "method", "page": 2, "blockIndex": i, "text": original} for i in range(2)]
            node = {"id": "n1", "label": "Post-processing", "evidence": evidence}
            material = SurveyMaterial(folder, {"nodes": [node]})
            key, = material.search({"terms": ["事后处理"], "nodes": ["n1"]})
            passage = material.passage(key)
            self.assertEqual((passage["sectionId"], passage["page"], passage["blockIndex"], passage["text"]),
                             ("method", 2, 1, original))

    def test_timeline_match_applies_only_to_the_span_with_the_in_range_citation(self):
        original = "The model rewrites each generated sentence after consulting corroborating material [1]."
        text = original + " " + "We record the answer and store it for inspection by independent readers. " * 20
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            ref = {"id": "ref-1", "number": 1, "title": "Retrieval-Augmented Revision",
                   "entry": "[1] Chen. Retrieval-Augmented Revision. 2023.",
                   "quotes": [{"text": original, "page": 3, "block_index": 0}]}
            section = {"id": "method", "title": "Methods", "level": 1, "references": [ref],
                       "blocks": [{"type": "text", "page": 3, "block_index": 0, "text": text.strip()}]}
            reader = {"title": "Survey", "pages": 3, "references": [ref], "sections": [section]}
            (folder / "reader.json").write_text(json.dumps(reader))
            material = SurveyMaterial(folder, {})
            self.assertGreater(len(material.spans), 1)
            query = {"terms": ["Retrieval-Augmented Revision"], "nodes": [], "since": 2023, "until": 2023}
            key, = material.search(query)
            passage = material.passage(key)
            self.assertIn(original, passage["text"])
            self.assertEqual(passage["papers"], [{"id": "ref-1", "title": ref["title"], "year": 2023}])
            self.assertEqual(material.search({**query, "since": 2024, "until": None}), [])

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
            material = SurveyMaterial(folder, {})
            matches = material.search({"terms": ["retrieval", "supporting evidence"], "nodes": []})
            self.assertIn("limitations", [material.passage(key)["sectionId"] for key in matches[:3]])

    def test_separate_methods_are_not_connected_as_one_technical_flow(self):
        def ask(stage, payload, decode, tokens):
            return decode({"paragraphs":[{"text":"Two interventions.", "evidenceIds":["E1", "E2"]}],
                           "flow":{"steps":[{"text":"EVER verifies during generation.", "evidenceIds":["E1"]},
                                            {"text":"RARR edits an existing answer.", "evidenceIds":["E2"]}]}})
        spec = {"id":"S1", "title":"Comparison", "questionIds":["Q1"], "evidenceIds":["E1","E2"]}
        part = draft(ask, {}, [], spec, {"E1":{"id":"E1"}, "E2":{"id":"E2"}})
        self.assertNotIn("flow", part)
        self.assertTrue(part["paragraphs"])

    def test_late_excerpt_preserves_which_method_the_original_paragraph_describes(self):
        opening = "Method A (Smith, 2020) verifies each sentence during generation."
        block = opening + " " + "Evidence is retrieved for the current sentence. " * 21 + "It then repairs the phrase."
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            source = {"type":"text", "text":block.strip(), "block_index":1, "page":1}
            section = {"id":"s", "title":"Methods", "level":1, "blocks":[source]}
            (folder / "reader.json").write_text(json.dumps({"title":"Survey", "pages":1, "sections":[section]}))
            material = SurveyMaterial(folder, {})
            key = next(k for k, (_, quote) in material.spans.items() if quote.endswith("repairs the phrase."))
            self.assertEqual(material.passage(key)["sourceLead"], opening)
            self.assertEqual(material.card(key, "A repair step", ["Q1"])["sourceLead"], opening)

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
            material = SurveyMaterial(folder, {})
            key = next(k for k, (_, text) in material.spans.items() if text == quote)
            passage = material.passage(key)
            card = material.card(key, "Adaptive decoding", ["Q1"])
            self.assertEqual((card["page"], card["blockIndex"], card["quote"]), (2, 7, quote))
            self.assertEqual(passage["sourceLead"], opening)
            self.assertEqual(card["sourceContext"], passage["sourceContext"])
            self.assertTrue(card["sourceContext"].endswith(method))
            self.assertNotIn(earlier, card["sourceContext"])
            self.assertIn(card["sourceContext"] + " " + quote, block)

            markdown.write_text(block.replace(quote, "An intervening sentence in this export. " + quote))
            material = SurveyMaterial(folder, {})
            key = next(k for k, (_, text) in material.spans.items() if text == quote)
            self.assertNotIn("sourceContext", material.passage(key))
