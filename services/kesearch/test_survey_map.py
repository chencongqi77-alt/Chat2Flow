import json
from copy import deepcopy
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from deal_survey.server import RequestError
from survey_map import Sources, _ask, _declared_families, _OutputLimit, _merge_figure, _organize, _read_notes, _validate, build_survey_map


class SurveyMapTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.dense = "Dense retrieval uses vector embeddings to rank passages [1]."
        self.sparse = "Sparse retrieval uses term matching to rank passages [2]."
        self.classification = "We categorize retrieval into two types: dense retrieval and sparse retrieval."
        self.reader = {
            "title": "A survey of retrieval", "pages": 4,
            "references": [{"id": "r1", "number": 1}, {"id": "r2", "number": 2}],
            "sections": [{"id": "survey", "level": 0, "title": "Survey", "blocks": []},
                         {"id": "intro", "parent_id": "survey", "title": "1 Introduction", "level": 1,
                          "blocks": [self.block(1, self.classification), self.block(2, self.dense + " " + self.sparse)],
                          "references": [self.ref("r1", self.dense), self.ref("r2", self.sparse)]},
                         {"id": "bibliography", "title": "REFERENCES", "level": 1,
                          "blocks": [self.block(3, "3.1 Bibliographic Garbage. Not body text.")]}]}
        self.save()

    def block(self, index, text):
        return {"type": "text", "page": 2, "block_index": index, "text": text}

    def test_figure_deployment_receives_images_and_main_deployment_receives_text(self):
        picture = self.folder / "sample.png"
        picture.write_bytes(b"test image")
        reply = json.dumps({"choices": [{"finish_reason": "stop", "message": {"content": "{}"}}]}).encode()
        with (patch.dict("os.environ", {"ALIYUN_API_KEY": "unit-test", "ALIYUN_FIGURE_MODEL": "vision"}),
              patch("aliyun.fetch_bounded", return_value=reply) as fetch):
            for images in [(), (picture,)]:
                self.assertEqual(_ask("text", "Read the survey.", {"title": "Survey"}, images), {})
            text, vision = [json.loads(call.args[0].data) for call in fetch.call_args_list]
            self.assertEqual((text["model"], vision["model"]), ("text", "vision"))
            self.assertIsInstance(text["messages"][-1]["content"], str)
            self.assertTrue(vision["messages"][-1]["content"][1]["image_url"]["url"].startswith("data:image/png;"))
            self.assertEqual(vision["response_format"], {"type": "json_object"})

    def ref(self, rid, text):
        return {"id": rid, "quotes": [{"page": 2, "block_index": 2, "text": text}]}

    def save(self):
        (self.folder / "reader.json").write_text(json.dumps(self.reader))

    def test_plain_prose_body_gives_taxonomy_and_exact_node_local_papers(self):
        result = build_survey_map(self.folder)
        self.assertFalse(any("Garbage" in n["label"] or "Introduction" in n["label"] for n in result["nodes"]))
        parent = next(n for n in result["nodes"] if n["label"] == "retrieval")
        categories = {n["label"]: n for n in result["nodes"] if n["parentId"] == parent["id"]}
        self.assertEqual(set(categories), {"dense retrieval", "sparse retrieval"})
        self.assertEqual({n["origin"] for n in categories.values()}, {"author"})
        dense = categories["dense retrieval"]
        self.assertEqual(sum(n["label"].lower() == "dense retrieval" for n in result["nodes"]), 1)
        self.assertEqual([p["referenceId"] for p in dense["papers"]], ["r1"])
        self.assertEqual(dense["papers"][0]["evidence"]["text"], self.dense)

    def test_author_families_resolve_pronouns_and_read_figure_panels_with_body_evidence(self):
        self.reader["sections"][1]["blocks"] = [
            self.block(1, "The encoding paradigm is evolving, and we categorize it into two stages: "
                          "static encoding and learned encoding, as shown in Figure 3."),
            self.block(2, "Static encoding is a fixed transformation."),
            self.block(3, "Learned encoding involves fitting a representation to data."),
            {"type": "figure", "kind": "image", "page": 2, "block_index": 4, "caption":
                 "Fig. 3. Two types of indexing procedures. (left) Sparse matching involves counting tokens. "
                 "(right) Dense matching involves measuring distance."},
            self.block(5, "Sparse matching uses discrete tokens for lookup."),
            self.block(6, "Dense matching uses embedding vectors."),
            self.block(7, "We classify distractors into two types: sparse matching and missing concept.")]
        self.save()
        empty = {"nodes": [], "figures": [], "title": "Survey"}
        result = _declared_families(empty, Sources(self.folder, self.reader))
        nodes = {n["label"].casefold(): n for n in result["nodes"]}
        self.assertEqual(nodes["learned encoding"]["parentId"], nodes["encoding paradigm"]["id"])
        self.assertEqual(nodes["sparse matching"]["parentId"], nodes["indexing procedures"]["id"])
        self.assertEqual([e["kind"] for e in nodes["dense matching"]["evidence"]], ["figure", "text"])
        self.assertNotIn("distractors", nodes)
        self.assertEqual(empty["nodes"], [])

    def test_span_ids_recover_exact_quotes_and_printed_paper_from_same_sentence(self):
        from survey_map import Sources, _indexed_passages, _read_notes
        def answer(model, instruction, data):
            _, _, sentences, _ = _indexed_passages(data["passages"])[1]
            dense, sparse = sentences.keys()
            return {"notes": [{"label": "Dense retrieval", "span": dense, "papers": [
                {"referenceId": "r1", "span": dense}, {"referenceId": "r2", "span": dense}]},
                {"label": "Sparse retrieval", "span": sparse},
                {"label": "Unlocated concept", "span": "missing"}]}

        corpus = Sources(self.folder, self.reader)
        with patch("survey_map._ask", side_effect=answer):
            notes = _read_notes(corpus, "test", self.reader["title"])
        self.assertEqual([n["evidence"]["text"] for n in notes], [self.dense, self.sparse])
        self.assertEqual(list(notes[0]["papers"]), ["r1"])
        self.assertEqual(notes[0]["papers"]["r1"]["evidence"]["blockIndex"], 2)

    def test_long_batch_with_unlocatable_notes_is_reread(self):
        long_text = " ".join([self.dense] * 200)
        self.reader["sections"][1]["blocks"][1]["text"] = long_text
        sources = Sources(self.folder, self.reader)
        batch = [["s0", "", self.classification, {}], ["s1", "", long_text, {}]]
        def answer(model, instruction, data):
            if len(data["passages"]) == 2:
                return {"notes": [{"label": "Retrieval", "span": "unrecognized"}]}
            return {"notes": [{"label": "Retrieval", "span": "p0.0"}]}

        with patch("survey_map._batches", return_value=[batch]), patch("survey_map._ask", side_effect=answer):
            notes = _read_notes(sources, "test", "Survey")
        self.assertIn(self.classification, [note["evidence"]["text"] for note in notes])

    def test_empty_heading_and_unlocatable_quotes(self):
        section = self.reader["sections"][1]
        section.update(blocks=[], title="2 Novel technical architecture")
        self.save()
        self.assertEqual(build_survey_map(self.folder)["nodes"], [])
        with self.assertRaises(RequestError):
            build_survey_map(self.folder, model="unused")

    def test_shortened_paper_quote_requires_its_own_marker(self):
        text = "Smith et al. (2020) measure dense retrieval quality [1], while sparse indexing [2] benefits other tasks."
        section = self.reader["sections"][1]
        self.reader["references"][0]["entry"] = "Smith, J. (2020). Dense retrieval."
        self.reader["references"][1]["number"] = "2"
        self.reader["bibliography"] = self.reader.pop("references")
        section["blocks"] = [self.block(2, text)]
        section["references"] = [self.ref("r1", text), self.ref("r2", text)]
        sources = Sources(self.folder, self.reader)
        self.assertEqual(sources.cited_excerpt("s0", "r2", "sparse indexing [2]"), "sparse indexing [2]")
        self.assertIsNone(sources.cited_excerpt("s0", "r1", "sparse indexing [2]"))
        self.assertIsNone(sources.cited_excerpt("s0", "r1", "measure dense retrieval quality"))
        self.assertEqual(sources.cited_excerpt("s0", "r1", "Smith et al. (2020) measure dense retrieval"),
                         "Smith et al. (2020) measure dense retrieval")

    def test_full_read_then_repair_unknown_parent_and_reject_fabricated_quotes(self):
        # Split the source into several chunks and ensure a final-page definition reaches the reader.
        section = self.reader["sections"][1]
        section["blocks"].extend(self.block(i, ("Background prose about indexing. " * 120)) for i in range(3, 42))
        section["blocks"].append({"type": "text", "page": 4, "block_index": 42, "text": "Reranking uses an additional relevance model."})
        self.save()
        visited = []
        reviewed = []

        def answer(model, instruction, data, images=(), tokens=0):
            if "passages" in data:
                visited.extend(row[2] for row in data["passages"])
                notes = []
                for src, _, text, refs in data["passages"]:
                    if self.dense in text:
                        notes.append({"label": "Dense retrieval", "src": src, "quote": self.dense,
                                      "explicit": False, "papers": [{"referenceId": "r1", "quote": self.dense},
                                                                    {"referenceId": "r2", "quote": self.dense}]})
                        notes.append({"label": "Invented claim", "src": src, "quote": "The survey proposes a new algorithm."})
                    if "Reranking" in text:
                        notes.append({"label": "Reranking", "src": src, "quote": text})
                return {"notes": notes}
            reviewed.append(data.get("review"))
            terms = {n["term"]: n["id"] for n in data["notes"]}
            self.assertEqual(set(terms), {"Dense retrieval", "Reranking"})
            dense = terms["Dense retrieval"]
            self.assertEqual(set(data["notes"][dense]["papers"]), {"r1"})
            return {"nodes": [{"id": "n1", "parentId": "missing" if len(reviewed) == 1 else None,
                               "label": "Dense retrieval", "author": True, "relation": "方法", "notes": [dense],
                               "papers": [{"note": dense, "referenceId": "r1"}]},
                              {"id": "n2", "parentId": None, "label": "Reranking", "relation": "方法",
                               "notes": [terms["Reranking"]]}]}
        with patch("survey_map._ask", side_effect=answer):
            result = build_survey_map(self.folder, model="test")
        self.assertEqual(len(reviewed), 2)
        self.assertIn("previousDraft", reviewed[1])
        self.assertIn("Reranking uses an additional relevance model.", visited)
        by_label = {n["label"].casefold(): n for n in result["nodes"]}
        self.assertEqual(by_label["reranking"]["origin"], "inferred")
        self.assertEqual(by_label["reranking"]["evidence"][0]["page"], 4)
        self.assertEqual(by_label["dense retrieval"]["origin"], "author")
        self.assertEqual(by_label["dense retrieval"]["parentId"], by_label["retrieval"]["id"])

    def test_fabricated_term_with_real_passage_and_circular_relationship_rejected(self):
        def answer(model, instruction, data, *args, **kwargs):
            if "passages" in data:
                return {"notes": [{"label": "Dense retrieval", "src": "s1", "quote": self.dense}]}
            return {"nodes": [{"id": "x", "parentId": None, "label": "Alien telepathy", "relation": "方法", "notes": [0]},
                              {"id": "cycle", "parentId": "cycle", "label": "Dense retrieval", "relation": "方法", "notes": [0]}]}
        with patch("survey_map._ask", side_effect=answer), self.assertRaises(ValueError):
            build_survey_map(self.folder, model="test")

    def test_truncated_chunk_reread_in_halves_without_repeating_other_chunks(self):
        sources = Sources(self.folder, self.reader)
        first = [["s0", "", self.classification, {}]]
        second = [["s1", "", self.dense, {}], ["s1", "", self.sparse, {}]]
        visited = []
        def answer(model, instruction, data):
            visited.append(data["passages"])
            if data["passages"] == second:
                raise _OutputLimit()
            return {"notes": []}
        with patch("survey_map._batches", return_value=[first, second]), patch("survey_map._ask", side_effect=answer):
            _read_notes(sources, "test", "Survey")
        self.assertEqual(visited, [first, second, second[:1], second[1:]])

    def test_partial_repair_keeps_only_closed_verified_branches(self):
        def answer(model, instruction, data, *args, **kwargs):
            if "passages" in data:
                return {"notes": [{"label": "Dense retrieval", "src": "s1", "quote": self.dense}]}
            return {"nodes": [
                {"id": "ok", "parentId": None, "label": "Dense retrieval", "notes": [0], "relation": "方法",
                 "papers": [{"note": 0, "referenceId": "absent"}]},
                {"id": "unknown", "parentId": None, "label": "Oncology", "notes": [0], "relation": "分类"},
                {"id": "orphan", "parentId": "unknown", "label": "retrieval", "notes": [0], "relation": "子类"}]}
        with patch("survey_map._ask", side_effect=answer):
            result = build_survey_map(self.folder, model="test")
        labels = [n["label"].lower() for n in result["nodes"]]
        self.assertCountEqual(labels, ["retrieval", "dense retrieval", "sparse retrieval"])
        self.assertNotIn("absent", [p["referenceId"] for n in result["nodes"] for p in n["papers"]])
        self.assertEqual(result["withheldCount"], 3)

    def test_misquoted_section_id_can_be_recovered_only_from_unique_original_text(self):
        self.reader["sections"][1]["blocks"].append(self.block(8, "The model’s encoder indexes dense vectors."))
        self.reader["sections"][1]["blocks"].append(self.block(9, self.dense))
        sources = Sources(self.folder, self.reader)
        notes = [{"label": "Dense encoder", "src": "wrong", "quote": "The model's encoder indexes dense vectors."},
                 {"label": "Ambiguous", "src": "wrong", "quote": self.dense},
                 {"label": "Fabrication", "src": "s0", "quote": "The model indexes imaginary spaces."}]
        with patch("survey_map._ask", return_value={"notes": notes}):
            result = _read_notes(sources, "test", "Survey")
        self.assertEqual([(n["src"], n["evidence"]["text"]) for n in result],
                         [("s2", "The model’s encoder indexes dense vectors.")])

    def test_method_figure_supplements_unrelated_body_concepts(self):
        self.reader["sections"][1]["blocks"].append({"type": "figure", "kind": "image", "page": 2,
                "block_index": 5, "caption": "Fig. 3. Taxonomy of reranking losses."})
        self.save()
        figure = {"id": "figure-loss", "parentId": None, "label": "Listwise losses (§ 2.1)", "origin": "author",
                  "relation": "分类", "evidence": [{"sectionId": "intro", "blockIndex": 5, "page": 2,
                  "text": "Listwise losses", "kind": "figure"}], "papers": []}
        with patch("survey_map.read_figure_tree", return_value=[figure]):
            result = build_survey_map(self.folder)
        self.assertEqual(result["structure"], "synthesized")
        self.assertIn("dense retrieval", {node["label"] for node in result["nodes"]})
        self.assertIn("figure-loss", {node["id"] for node in result["nodes"]})
        proposed = dict(figure, id="body-loss", label="Listwise losses.")
        self.assertEqual(len(_merge_figure([figure], [proposed])), 1)

    def test_overview_figure_agent_verifies_passages_and_preserves_printed_topology(self):
        self.reader["sections"][1]["blocks"].append({"type":"figure", "kind":"image", "page":2,
            "block_index":5, "caption":"Fig. 1. Categorization of this survey."})
        self.save()
        ev = {"sectionId":"intro", "blockIndex":5, "page":2, "kind":"figure", "text":"Printed category"}
        root = {"id":"diagram-category", "parentId":None, "label":"Retrieval systems", "origin":"author",
                "relation":"作者图示分类", "evidence":[ev], "papers":[]}
        leaf = {**root, "id":"diagram-method", "parentId":root["id"], "label":"Dense retrieval", "evidence":[ev],
                "papers":[{"referenceId":"r1", "evidence":{**ev, "text":"Dense retrieval · Smith [1]"}}]}
        printed = [root, leaf]
        def verify(model, instruction, records, images, *, tokens):
            self.assertEqual(images, [])
            row = next(c for c in records["categories"] if c["id"] == leaf["id"])
            source = next(key for key, text in row["passages"].items() if self.dense in text)
            return {"matches": {root["id"]: "invented-source", leaf["id"]: source}}

        with patch("survey_map.read_figure_tree", side_effect=lambda *_: deepcopy(printed)), \
             patch("survey_map.read_figure_root", return_value="Retrieval methods"), \
             patch("survey_map._ask", side_effect=verify) as agent:
            preview = build_survey_map(self.folder)
            agent.assert_not_called()
            reviewed = build_survey_map(self.folder, model="configured")
            agent.assert_called_once()
            agent.side_effect = lambda *a, **kw: {"matches": {"unrecognized": "s3"}}
            with self.assertRaises(RequestError):
                build_survey_map(self.folder, model="configured")
        fields = ("id","parentId","label","papers")
        self.assertEqual([[n[k] for k in fields] for n in reviewed["nodes"]],
                         [[n[k] for k in fields] for n in printed])
        self.assertEqual(reviewed["nodes"][0]["evidence"], [ev])
        self.assertNotIn("verifiedByAgent", reviewed["nodes"][0])
        self.assertTrue(reviewed["nodes"][1]["verifiedByAgent"])
        self.assertIn(self.dense, reviewed["nodes"][1]["evidence"][-1]["text"])
        self.assertEqual(preview["structure"], "author-figure")
        self.assertEqual(preview["rootLabel"], "Retrieval methods")
        self.assertEqual([(n["id"], n["parentId"], n["label"], n["papers"]) for n in preview["nodes"]],
                         [(n["id"], n["parentId"], n["label"], n["papers"]) for n in printed])
        self.assertTrue(any(e["kind"] == "text" for e in preview["nodes"][1]["evidence"]))

    def test_chinese_grouping_rejects_methods_absent_from_published_passages(self):
        # Feng et al., CCL 2024, abstract. https://aclanthology.org/2024.ccl-2.9/
        passages = ["检索时机规划、检索技术、以及检索结果的利用",
                    "检索增强任务的数据集和评价方法"]
        self.reader["sections"][1]["blocks"] = [self.block(i, text) for i, text in enumerate(passages)]
        sources = Sources(self.folder, self.reader)
        labels = ["检索时机规划", "检索结果利用", "检索增强评价方法", "FAKE-BERT检索技术"]
        notes = [{"src": src, "label": item["text"], "evidence": item,
                  "papers": {}, "explicit": False} for src, item in sources.text.items()]
        rows = [{"id": str(i), "parentId": None, "label": label, "notes": [j],
                 "relation": "研究主题"} for i, (label, j) in enumerate(zip(labels, [0, 0, 1, 0]))]
        nodes, rejected = _validate(rows, notes, sources)
        self.assertEqual([n["label"] for n in nodes], labels[:3])
        self.assertEqual(len(rejected), 1)
        self.assertEqual(nodes[2]["evidence"][0]["text"], passages[1])
        self.assertEqual({n["origin"] for n in nodes}, {"inferred"})

    def test_agent_can_attach_to_verified_figure_and_omit_redundant_wrapper(self):
        sources = Sources(self.folder, self.reader)
        notes = [{"label": "Dense retrieval", "parentHint": "retrieval", "src": "s1", "explicit": False,
                  "evidence": dict(sources.text["s1"], text=self.dense), "papers": {}}]
        figure = [{"id": "f1", "parentId": None, "label": "Retrieval (§3)", "evidence": [], "papers": []}]
        rows = [{"id": "root", "parentId": None, "label": "Retrieval Taxonomy", "notes": [0], "relation": "研究主题"},
                {"id": "child", "parentId": "F0", "label": "Dense retrieval", "notes": [0], "relation": "方法"}]
        with patch("survey_map._ask", return_value={"nodes": rows}):
            nodes, withheld = _organize(sources, "test", "A Survey of Retrieval", notes, figure)
        self.assertEqual(withheld, 0)
        self.assertEqual([(n["label"], n["parentId"]) for n in nodes], [("Dense retrieval", "f1")])
        with patch("survey_map._ask", return_value={"nodes": []}), self.assertRaises(ValueError):
            _organize(sources, "test", "A Survey of Retrieval", notes, figure)

    def test_supported_definition_does_not_establish_an_unrelated_figure_edge(self):
        sources = Sources(self.folder, self.reader)
        notes = [{"label": "Dense retrieval", "parentHint": "retrieval methods", "src": "s1",
                  "explicit": False, "evidence": dict(sources.text["s1"], text=self.dense), "papers": {}}]
        figure = [{"id": "f1", "parentId": None, "label": "Training data bias", "evidence": [], "papers": []}]
        rows = [{"id": "n1", "parentId": "f1", "label": "Dense retrieval", "notes": [0], "relation": "方法"}]
        nodes, problems = _validate(rows, notes, sources, figure_nodes=figure)
        self.assertEqual(nodes, [])
        self.assertIn("no passage connects", problems[0])

    def test_model_cannot_claim_an_unprinted_topic_from_an_organization_chart(self):
        sources = Sources(self.folder, self.reader)
        evidence = dict(sources.text["s1"], text=self.dense)
        notes = [{"src": "s1", "label": "Dense retrieval", "evidence": evidence, "papers": {}, "explicit": False}]
        figure = {"kind": "figure", "sectionId": "intro", "page": 2, "blockIndex": 5,
                  "text": "Fig. 1. An overview of the paper organization."}
        rows = [{"id": "n1", "parentId": None, "label": "Dense retrieval", "relation": "方法",
                 "notes": [0], "figure": 0}]
        nodes, rejected = _validate(rows, notes, sources, figures=[figure])
        self.assertEqual(rejected, [])
        self.assertEqual(nodes[0]["evidence"], [evidence])

    def test_model_extends_text_outline_and_keeps_branches_missing_from_its_notes(self):
        quantization = "Product quantization stores a compact code for each document vector [1]."
        anonymization = "Names and identifying details are removed before the records are released."
        sections = [
            {"id": "vectors", "level": 1, "title": "1 Vector compression", "blocks": [self.block(2, quantization)],
             "references": [self.ref("r1", quantization)]},
            {"id": "privacy", "level": 1, "title": "2 Privacy controls", "blocks": [self.block(3, anonymization)]}]
        self.reader["sections"] = sections
        self.save()
        preview = build_survey_map(self.folder)
        attempts = []

        def answer(model, instruction, data, *args, **kwargs):
            if "passages" in data:
                return {"notes": [{"label": "Product quantization", "span": "p0.0",
                                   "papers": [{"referenceId": "r1", "span": "p0.0"}]}]}
            branches = {label: nid for nid, label, _ in data["textTree"]}
            self.assertEqual(set(branches), {"Vector compression", "Privacy controls"})
            attempts.append(data.get("review"))
            # A physically grounded detail can still be assigned to the wrong branch.
            parent = branches["Privacy controls"] if len(attempts) == 1 else branches["Vector compression"]
            return {"nodes": [{"id": "detail", "parentId": parent, "label": "Product quantization",
                               "notes": [0], "relation": "方法", "papers": [{"referenceId": "r1", "note": 0}]}]}

        with patch("survey_map._ask", side_effect=answer):
            result = build_survey_map(self.folder, model="test")
        self.assertIn("no passage connects", attempts[1]["problems"][0])
        roots = {n["label"]: n["id"] for n in result["nodes"] if not n["parentId"]}
        self.assertEqual(roots, {n["label"]: n["id"] for n in preview["nodes"] if not n["parentId"]})
        node = next(n for n in result["nodes"] if n["label"] == "Product quantization")
        self.assertEqual(node["parentId"], roots["Vector compression"])
        self.assertTrue(node["verifiedByAgent"])
        self.assertFalse(any(n.get("verifiedByAgent") for n in result["nodes"] if not n["parentId"]))
        paper, = node["papers"]
        self.assertEqual((paper["referenceId"], paper["evidence"]["text"]), ("r1", quantization))

    def test_compact_review_confirms_and_extends_only_the_supported_scope(self):
        printed = "5) General Research: General research includes automatic impression generation."
        detail = "Automatic impression generation summarizes the findings of a radiology report [1]."
        sections = [{"id": "education", "title": "1 Education and Tutoring", "level": 1,
                     "blocks": [self.block(1, printed), self.block(2, detail)]},
                    {"id": "retrieval", "title": "2 Retrieval", "level": 1, "blocks": [self.block(3, self.dense)]}]
        self.reader["sections"] = sections
        corpus = Sources(self.folder, self.reader)
        body = [{"id": sid, "label": label, "parentId": None, "relation": "研究主题",
                 "evidence": [corpus.text[src]], "papers": []}
                for sid, label, src in [("education", "Education and Tutoring", "s0"), ("retrieval", "Retrieval", "s2")]]
        notes = [{"label": label, "src": src, "parentHint": hint, "evidence": corpus.text[src], "papers": {},
                  "explicit": False} for label, src, hint in [("General Research", "s0", "General Research"),
                  ("Automatic impression generation", "s1", "General Research"), ("Dense retrieval", "s2", "Retrieval")]]
        def answer(model, instruction, data, *args, **kwargs):
            items = {n["term"]: n for n in data["notes"]}
            group = items["General Research"]
            child = items["Automatic impression generation"]
            other = items["Dense retrieval"]
            self.assertEqual((child["sectionBranch"], child["printedSubheading"]), ("T0", "General Research"))
            repair = "review" in data
            if repair:
                self.assertIn("no passage connects", data["review"]["problems"][0])
            return {"nodes": [{"note": group["id"], "parentId": "T0", "relation": "子类"},
                              {"note": child["id"], "parentId": f'N{group["id"]}' if repair else "T0", "relation": "方法"},
                              {"note": other["id"], "confirmId": "T1"}]}
        with patch("survey_map._ask", side_effect=answer) as ask:
            result, withheld = _organize(corpus, "test", "Survey", notes, [], body)
        self.assertEqual((ask.call_count, withheld), (2, 0))
        group, child, confirmed = result
        self.assertEqual((group["parentId"], child["parentId"], confirmed["id"]), ("education", group["id"], "retrieval"))
        self.assertEqual(confirmed["evidence"], [corpus.text["s2"]])
        self.assertTrue(all(n["verifiedByAgent"] for n in result))

    def test_note_repeating_its_parent_confirms_the_original_branch(self):
        source = Sources(self.folder, self.reader)
        note = {"label": "Dense retrieval", "parentHint": "", "src": "s1", "explicit": False,
                "evidence": dict(source.text["s1"], text=self.dense), "papers": {}}
        parent = {"id": "dense", "label": "Dense retrieval", "parentId": None, "relation": "研究主题",
                  "evidence": [source.text["s1"]], "papers": []}
        row = {"id": "addition", "label": "Dense Retrieval", "parentId": "dense", "notes": [0], "relation": "方法"}
        nodes, issues = _validate([row], [note], source, body_nodes=[parent])
        self.assertEqual(issues, [])
        self.assertEqual([(n["id"], n["parentId"]) for n in nodes], [("dense", None)])

    def test_partial_figure_keeps_homonymous_text_leaves_in_their_own_sections(self):
        sections = []
        for chapter, topic in enumerate(("Lexical matching", "Vector search"), 1):
            sections.append({"id": f"c{chapter}", "title": f"{chapter} {topic}", "level": 1})
            sections.append({"id": f"s{chapter}", "title": f"{chapter}.1 Error analysis", "level": 2,
                             "blocks": [self.block(chapter, f"Error analysis identifies failures in {topic}.")]})
        self.reader["sections"] = sections
        self.save()
        figure = {"id": "local-diagram", "label": "Reranking losses", "parentId": None, "relation": "分类",
                  "origin": "author", "evidence": [], "papers": []}
        with patch("survey_map._figure_tree", return_value=([figure], None, None, None)):
            nodes = build_survey_map(self.folder)["nodes"]
        leaves = [n for n in nodes if n["label"] == "Error analysis"]
        self.assertEqual(len({n["parentId"] for n in leaves}), 2)

        # A model can identify the right phrase while citing the other chapter.
        corpus = Sources(self.folder, self.reader)
        note = {"label": "Error analysis", "src": "s1", "explicit": False, "papers": {},
                "evidence": corpus.text["s1"]}
        row = {"id": "copy", "parentId": leaves[0]["parentId"], "label": "Error analysis",
               "relation": "研究主题", "notes": [0]}
        accepted, problems = _validate([row], [note], corpus, body_nodes=nodes[1:])
        self.assertEqual(accepted, [])
        self.assertIn("different section", problems[0])

    def test_missing_subheading_inherits_chapter_but_an_omitted_appendix_example_is_not_a_root(self):
        section = {"id": "encoders", "title": "2 Encoders", "level": 1, "blocks": []}
        body = {"id": "paired", "title": "2.1 Paired training", "level": 2,
                "blocks": [self.block(1, "Dual encoders compare embeddings of queries and documents.")]}
        omitted = {"id": "datasets", "title": "G Datasets", "level": 1, "blocks": []}
        detail = {"id": "birds", "title": "G.1 Bird photographs", "level": 2,
                  "blocks": [self.block(2, "Birdsnap measures recognition of fine-grained bird categories.")]}
        corpus = Sources(self.folder, {"sections": [section, body, omitted, detail]})
        # The outline budget retained the chapter, anchored to its first subsection.
        backbone = [{"id": "chapter", "parentId": None, "label": "Encoders", "relation": "研究主题",
                     "evidence": [corpus.text["s0"]], "papers": []}]
        notes = [{"label": term, "src": src, "parentHint": "", "evidence": corpus.text[src],
                  "papers": {}, "explicit": False} for src, term in [("s0", "Dual encoders"), ("s1", "Birdsnap")]]
        rows = [{"id": f"n{i}", "parentId": None, "label": n["label"], "notes": [i], "relation": "方法"}
                for i, n in enumerate(notes)]
        nodes, problems = _validate(rows, notes, corpus, body_nodes=backbone)
        self.assertEqual([(n["label"], n["parentId"]) for n in nodes], [("Dual encoders", "chapter")])
        self.assertIn("outside the retained outline", problems[0])


if __name__ == "__main__":
    unittest.main()
