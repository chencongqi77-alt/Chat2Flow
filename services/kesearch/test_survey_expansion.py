from hashlib import sha256
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from survey_expansion import expand_survey_map


class SurveyExpansionTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)
        self.references = [{"id":f"r{i}", "number":i, "title":f"Paper {i}",
                            "url":f"https://doi.org/10.1234/paper.{i}"} for i in (1,2,3)]
        self.quote = "Replication Bias. Frequent repeated examples influence memorization [2]."
        other = "3.1.2 Knowledge Boundary. Novel facts fall outside training data [3]."
        blocks = ["3.1.1 Data Bias. Training data quality affects output.", self.quote, other]
        self.reader = {"pages":8, "title":"Survey", "references":self.references, "sections":[{
            "id":"s", "title":"3.1 Hallucination causes", "blocks":[
                {"type":"text", "page":7, "block_index":i, "text":b} for i,b in enumerate(blocks)],
            "references":[{"id":"r2", "number":2, "quotes":[{"page":7, "block_index":1, "text":self.quote}]},
                          {"id":"r3", "number":3, "quotes":[{"page":7, "block_index":2, "text":other}]}]}]}
        (self.folder / "reader.json").write_text(json.dumps(self.reader))
        original = {"kind":"figure", "text":"Data Bias [1]", "page":4, "sectionId":"s", "blockIndex":5}
        self.map = {"title":"Survey", "nodes":[{"id":"data", "parentId":None, "label":"Data Bias",
                    "origin":"author", "evidence":[original],
                    "papers":[{"referenceId":"r1", "evidence":original}]}]}
        self.papers = {r["id"]:{"referenceId":r["id"], "title":r["title"], "kind":"abstract",
                               "url":"https://aclanthology.org/2020.example/", "text":
                               "A prefix retrieval test measures memorization errors."} for r in self.references}
        self.paper_sentence = "Removal of duplicate training spans cut memorization by 10% in our experiment."
        self.papers["r2"]["passages"] = [{"kind":"fulltext", "page":7, "text":self.paper_sentence,
                                         "url":"https://aclanthology.org/2020.example.pdf#page=7"}]

    def run_map(self, result, read=True, calls=None):
        def read_sources(folder, refs):
            self.assertEqual({r["id"] for r in refs}, {"r1","r2"})
            return {r["id"]:self.papers[r["id"]] for r in refs} if read else {}

        def ask(model, instruction, records, **options):
            if calls is not None:
                calls.append([r["paper"] for r in records["papers"]])
            return {"concepts":result, "skipped":[r["paper"] for r in records["papers"]
                                                if r["paper"] not in {c["paper"] for c in result}]}

        return expand_survey_map(self.folder, self.map, "model", ask=ask, read_sources=read_sources)

    def test_body_only_paper_bridges_subsection_to_primary_page(self):
        result = self.run_map([{"paper":"r2", "bridge":0, "sentence":"p1.0",
                                "label":"Removal of duplicate training spans", "relation":"方法"}])
        self.assertEqual(len(result["nodes"]), 1)
        node = result["nodes"][0]
        self.assertEqual((node["id"],node["parentId"],node["label"]), ("data",None,"Data Bias"))
        self.assertEqual([(p["referenceId"],p["origin"]) for p in node["papers"]],
                         [("r1","figure"),("r2","supplement")])
        paper = node["papers"][1]
        self.assertEqual(paper["evidence"]["text"], self.quote)
        finding = paper["findings"][0]
        self.assertEqual((finding["text"], finding["section"], finding["page"]), (self.paper_sentence,"fulltext",7))
        self.assertTrue(finding["url"].endswith("#page=7"))
        self.assertEqual(result["expansion"]["addedAssignments"], 1)
        self.assertEqual(len(self.map["nodes"][0]["papers"]), 1)

    def write_table(self, table, block_index, page):
        (self.folder / "source.pdf").write_bytes(b"document")
        (self.folder / "cloud").mkdir()
        (self.folder / "reading").mkdir()
        (self.folder / "cloud/full.md").write_text(table)
        archive = self.folder / "cloud/result.zip"
        layout = [{}] * block_index + [{"type":"table", "table_body":table, "page_idx":page - 1}]
        with ZipFile(archive, "w") as bundle:
            bundle.writestr("layout.json", json.dumps(layout))
        source = {"zip_sha256":sha256(archive.read_bytes()).hexdigest(), "content_list_member":"layout.json"}
        (self.folder / "reading/survey.json").write_text(json.dumps({"source":source}))

    def test_chapter_table_in_appendix_only_attributes_the_study_column(self):
        heading = "Planning Methods (Tables 1–2)"
        primary = "DEPS (Wang et al., 2023b)"
        table = (f"<table><tr><td>Method Name</td><td>Dataset</td></tr><tr><td>{primary}</td>"
                 "<td>Example tasks (Smith et al., 2020)</td></tr><tr><td>System (Lee et al., 2020)</td>"
                 "<td>A second benchmark for task planning</td></tr></table>")
        refs = [{"id":rid, "title":title, "entry":f"{author}. {year}. {title}."}
                for rid, author, year, title in [("deps", "Yan Wang", "2023b", "The planning study"),
                    ("dataset", "Ann Smith", "2020", "Benchmark tasks"), ("lee1", "A Lee", "2020", "One system"),
                    ("lee2", "B Lee", "2020", "Another system")]]
        reader = {"pages":8, "title":"Survey", "references":refs, "sections":[
            {"id":"methods", "title":"2 " + heading, "blocks":[{"type":"text", "page":2, "block_index":0,
              "text":"The methods for generating plans are summarized in the appendix."}]},
            {"id":"refs", "title":"References", "blocks":[{"type":"figure", "kind":"table", "page":8,
              "block_index":1, "caption":"Table 2: Planning methods"}]}]}
        (self.folder / "reader.json").write_text(json.dumps(reader))
        self.write_table(table, 1, 8)
        evidence = {"sectionId":"methods", "kind":"text", "page":2, "blockIndex":0, "text":"Planning methods"}
        node = {"id":"chapter", "parentId":None, "label":heading, "evidence":[evidence], "papers":[]}
        result = expand_survey_map(self.folder, {"structure":"synthesized", "nodes":[node]})
        papers = result["nodes"][0]["papers"]
        self.assertEqual([p["referenceId"] for p in papers], ["deps"])
        self.assertEqual(papers[0]["evidence"], {"sectionId":"refs", "page":8, "blockIndex":1,
                         "kind":"table", "text":"Table 2: Planning methods · " + primary})

    def test_merged_taxonomy_rows_assign_only_study_cells_to_local_subcategories(self):
        table = ('<table><tr><th colspan="2">Strategy</th><th>Description</th><th>Example Works</th></tr>'
                 '<tr><td rowspan="2">Feedback</td><td>Self-Reflection</td><td>Compare with [3]</td>'
                 '<td>Reflection [1]</td></tr><tr><td>External Feedback</td><td>Prior baseline [3]</td>'
                 '<td>External optimization [2]</td></tr></table>')
        self.write_table(table, 1, 7)
        section = self.reader["sections"][0]
        section["title"] = "4 Optimization"
        section["blocks"] = [{"type":"text", "page":7, "block_index":0, "text":"Approaches to optimization."},
            {"type":"figure", "kind":"table", "page":7, "block_index":1, "caption":"Table 7. Representative strategies."}]
        section["references"] = []
        (self.folder / "reader.json").write_text(json.dumps(self.reader))
        ev = {"kind":"text", "sectionId":"s", "blockIndex":0, "page":7, "text":"Approaches to optimization."}
        nodes = [{"id":nid, "parentId":parent, "label":label, "evidence":[ev], "papers":[]}
                 for nid, parent, label in [("chapter", None, "Optimization"), ("feedback", "chapter", "Feedback-based Optimization"),
                     ("self", "feedback", "Self-Reflection"), ("external", "feedback", "External Feedback")]]
        result = expand_survey_map(self.folder, {"structure":"synthesized", "nodes":nodes})
        self.assertEqual([(n["id"], p["number"], p["evidence"]["blockIndex"]) for n in result["nodes"] for p in n["papers"]],
                         [("self", 1, 1), ("external", 2, 1)])

    def test_missing_numbered_sibling_credits_its_studies_to_the_printed_section(self):
        section = self.reader["sections"][0]
        section["title"] = "3.1 Training Strategies"
        quote = "Optimus-1 [2] utilizes a model of prior experience."
        self.references[1]["title"] = "Optimus-1: Using memory for learning"
        section["blocks"] = [
            {"type":"text", "page":7, "block_index":0, "text":"3.1.1 Data Bias. This is the first strategy."},
            {"type":"text", "page":7, "block_index":1, "text":"3.1.2 Memory. " + quote}]
        section["references"] = [{"id":"r2", "number":2, "quotes":[{"page":7, "block_index":1, "text":quote}]}]
        (self.folder / "reader.json").write_text(json.dumps(self.reader))
        ev = {"kind":"text", "sectionId":"s", "blockIndex":0, "page":7, "text":section["blocks"][0]["text"]}
        nodes = [{"id":nid, "parentId":parent, "label":label, "evidence":[ev], "papers":[]}
                 for nid, parent, label in [("training", None, "Training Strategies"), ("data", "training", "Data Bias"),
                                            ("other", None, "Memory")]]
        result = expand_survey_map(self.folder, {"structure":"synthesized", "nodes":nodes})
        self.assertEqual([(n["id"], p["number"]) for n in result["nodes"] for p in n["papers"]], [("training", 2)])

    def test_review_note_repeating_its_own_printed_heading_keeps_named_examples(self):
        section = self.reader["sections"][0]
        section["title"] = "7.3 Embodied Intelligence"
        quotes = ["In simulation settings, agents like Voyager [1] illustrate how memory aids learning.",
                  "RL-based approaches such as SayCan [2] ground reasoning in real-world robotic actions.",
                  "RL-based approaches such as OtherBot [3] ground reasoning in real-world robotic actions."]
        for ref, title in zip(self.references, ["Voyager: An open-ended embodied agent",
                "Grounding language in robotic affordances", "Optimizing parallel network transfers"]):
            ref["title"] = title
        section["blocks"] = [{"type":"text", "page":7, "block_index":i, "text":q} for i,q in enumerate(quotes)]
        section["references"] = [{"id":r["id"], "number":r["number"], "quotes":[{"page":7, "block_index":i, "text":q}]}
                                 for i,(r,q) in enumerate(zip(self.references, quotes))]
        (self.folder / "reader.json").write_text(json.dumps(self.reader))
        ev = {"kind":"text", "sectionId":"s", "blockIndex":0, "page":7, "text":quotes[0]}
        node = {"id":"chapter", "parentId":None, "label":"Embodied Intelligence", "evidence":[ev], "papers":[]}
        duplicate = dict(node, id="note", parentId="chapter")
        result = expand_survey_map(self.folder, {"structure":"synthesized", "nodes":[duplicate, node]})
        self.assertEqual([(n["id"], [(p["number"], p["evidence"]["text"]) for p in n["papers"]]) for n in result["nodes"]],
                         [("chapter", [(1, quotes[0]), (2, quotes[1])])])

    def test_run_in_heading_keeps_grouped_author_year_references_and_separates_backbone(self):
        quote = "Grounded planning improves feasibility (Wang et al., 2023; Smith et al., 2020)."
        narrative = "Wang et al. (2023) developed grounded planning using GPT-2 (Jones et al., 2019)."
        refs = [{"id":rid, "title":title, "entry":f"{author}. {year}. {title}."}
                for rid, author, year, title in [("wang", "Yang Wang", "2023", "Grounded planning"),
                    ("smith", "Ann Smith", "2020", "Feasible plans"), ("gpt", "Tom Jones", "2019", "GPT-2 model")]]
        reader = {"title":"Survey", "pages":3, "references":refs, "sections":[{"id":"s", "title":"2 Methods",
            "blocks":[{"type":"text", "page":2, "block_index":0, "text": "Grounded Planning " + quote + " " + narrative}],
            "references":[{"id":r["id"], "quotes":[{"page":2, "block_index":0, "text":q} for q in lines]}
                          for r, lines in zip(refs, [[quote,narrative], [quote], [narrative]])]}]}
        (self.folder / "reader.json").write_text(json.dumps(reader))
        ev = {"sectionId":"s", "kind":"text", "page":2, "blockIndex":0, "text":quote}
        node = {"id":"topic", "parentId":None, "label":"Grounded Planning", "evidence":[ev], "papers":[]}
        result = expand_survey_map(self.folder, {"structure":"synthesized", "nodes":[node]})
        self.assertEqual({p["referenceId"] for p in result["nodes"][0]["papers"]}, {"wang", "smith"})

    def test_explicit_named_studies_under_chapter_when_their_own_subtopics_are_missing(self):
        titles = ["Bootstrap Your Own Latent: A New Approach", "A Simple Framework for Contrastive Learning of Visual Representations",
                  "Improved baselines with momentum contrastive learning"]
        quotes = ["DeepMind proposed Bootstrap Your Own Latent (BYOL) [1] without using negative samples.",
                  "SimCLR [2] is proposed by Brain Team and utilizes hard parameter sharing.",
                  "SimCLR [3] is proposed by Another Team and utilizes hard parameter sharing."]
        refs = [dict(r, title=t) for r,t in zip(self.references, titles)]
        reader = {"title":"Survey", "pages":4, "references":refs, "sections":[{"id":"s", "title":"4.6 Learning by Sharing",
            "blocks":[{"type":"text", "page":4, "block_index":i, "text":q} for i,q in enumerate(quotes)],
            "references":[{"id":r["id"], "number":r["number"], "quotes":[{"page":4, "block_index":i, "text":q}]}
                          for i,(r,q) in enumerate(zip(refs, quotes))]}]}
        (self.folder / "reader.json").write_text(json.dumps(reader))
        ev = {"sectionId":"s", "kind":"text", "page":4, "blockIndex":0, "text":quotes[0]}
        node = {"id":"sharing", "parentId":None, "label":"Learning by Sharing", "evidence":[ev], "papers":[]}
        result = expand_survey_map(self.folder, {"structure":"synthesized", "nodes":[node]})
        self.assertEqual([(p["referenceId"], p["evidence"]["text"]) for p in result["nodes"][0]["papers"]],
                         [("r1", quotes[0]), ("r2", quotes[1])])

    def test_rejects_unknown_citation_placement_unsubstantiated_number_or_title(self):
        row = {"paper":"r2", "bridge":0, "sentence":"p1.0", "label":"Removal of duplicate spans", "relation":"方法"}
        result = self.run_map([dict(row, paper="r3"), dict(row, sentence="p1.6"), dict(row, bridge=2),
                               dict(row, label="Removal of 77% duplicate spans"),
                               dict(row, label="Duplicate training spans increased memorization"), dict(row, label="Paper 2"),
                               dict(row, label="Cosmic rays and astrophysical jets")])
        self.assertEqual([p["referenceId"] for p in result["nodes"][0]["papers"]], ["r1","r2"])
        self.assertFalse(any(p.get("findings") for p in result["nodes"][0]["papers"]))
        self.assertEqual(result["expansion"]["usedPapers"], 0)

    def test_rereads_only_changed_paper_and_keeps_verified_abstract_claim(self):
        passages = self.papers["r2"].pop("passages")
        calls = []
        claim = {"paper":"r2", "bridge":0, "sentence":"p0.0", "label":"Prefix retrieval test", "relation":"方法"}
        self.run_map([claim], calls=calls)
        cached = self.run_map([], calls=calls)
        self.assertEqual(cached["expansion"]["usedPapers"], 1)
        self.assertEqual(calls, [["r1","r2"]])
        self.papers["r2"]["passages"] = passages
        updated = self.run_map([dict(claim, sentence="p1.0", label="Duplicate training spans")], calls=calls)
        self.assertEqual(calls, [["r1","r2"], ["r2"]])
        primary = [f["section"] for f in updated["nodes"][0]["papers"][1]["findings"]]
        self.assertEqual(primary, ["abstract","fulltext"])

    def test_repair_reads_only_unsupported_paper_and_relocates_unique_verbatim_phrase(self):
        seen = []
        def ask(model, instruction, payload, **options):
            seen.append([r["paper"] for r in payload["papers"]])
            label = "Fabricated architecture achieved 99% reduction"
            if "review" in payload:
                label = "Removal of duplicate training spans"
            return {"concepts":[{"paper":"r2", "bridge":0, "sentence":"p0.0",
                                 "label":label, "relation":"方法"}], "skipped":["r1"]}
        result = expand_survey_map(self.folder, self.map, "model", ask=ask,
                                   read_sources=lambda folder, refs: self.papers)
        self.assertEqual(seen, [["r1","r2"], ["r2"]])
        self.assertEqual(result["nodes"][0]["papers"][1]["findings"][0]["page"], 7)

    def test_unavailable_paper_keeps_original_and_reports_no_external_claim(self):
        result = self.run_map([], read=False)
        self.assertEqual([p["referenceId"] for p in result["nodes"][0]["papers"]], ["r1","r2"])
        self.assertFalse(any(p.get("findings") for p in result["nodes"][0]["papers"]))
        self.assertTrue(result["expansion"]["retryable"])
        self.assertEqual(result["expansion"]["status"], "unavailable")

    def test_rejects_mismatched_named_benchmark_and_generators_used_as_baselines(self):
        from survey_expansion import _supports_placement
        parent = self.map["nodes"][0]
        ref = {"number":3}
        paper = {"title":"PipeCheck: Optimizing pipelines", "text":"Our system optimizes pipelines."}
        def accepts(quote):
            return _supports_placement((parent, {"text":quote}, None, None), ref, paper)
        self.assertFalse(accepts("For example, PipeCheckXL-Wiki [3] annotates synthetic articles."))
        self.assertFalse(accepts("The content generated in these studies often originates from models with lesser capabilities, such as PipeCheck [3]."))
        self.assertFalse(accepts("These studies compared against PipeCheck [3]."))
        self.assertTrue(accepts("PipeCheck [3] introduces a mechanism to measure bias."))
        self.assertFalse(accepts("Smith et al. [3] introduce the Parametric Knowledge Guiding (PKG) framework."))

    def test_section_paper_and_explicit_examples_keep_their_own_citations(self):
        self.references[1]["title"] = "ExampleNet for masked prediction"
        self.references[2]["title"] = "Learning to reconstruct inputs"
        self.references.append({"id": "web", "number": 4, "title": "Code archive", "link_kind": "resource"})
        rows = [
            ("section", "2 Training objectives", "", "Training objectives [1] improve model accuracy.", "r1"),
            ("first", "2.1 Masked prediction", "Masked prediction. ", "Typical examples include ExampleNet [2].", "r2"),
            ("second", "2.2 Denoising", "Denoising. ",
             "Reconstructing inputs, as demonstrated by CleanNets [3], improves denoising accuracy.", "r3"),
        ]
        self.reader["sections"] = []
        nodes = []
        for i, (sid, heading, prefix, quote, rid) in enumerate(rows, 1):
            passage = prefix + quote
            self.reader["sections"].append({"id": sid, "title": heading,
                "blocks": [{"type": "text", "page": i, "block_index": 0, "text": passage}],
                "references": [{"id": rid, "number": i, "quotes": [{"page": i, "block_index": 0, "text": quote}]}]})
            ev = {"kind": "text", "sectionId": sid, "page": i, "blockIndex": 0, "text": passage}
            nodes.append({"id": sid, "parentId": None if i == 1 else "section", "label": heading.split(" ", 1)[1],
                          "origin": "inferred", "evidence": [ev], "papers": []})
        nodes[0]["papers"] = [{"referenceId": rid, "evidence": nodes[0]["evidence"][0]} for rid in ("unknown", "web")]
        (self.folder / "reader.json").write_text(json.dumps(self.reader))
        result = expand_survey_map(self.folder, {"structure": "synthesized", "nodes": nodes})
        papers = {n["id"]: n["papers"] for n in result["nodes"]}
        self.assertEqual({sid: [p["referenceId"] for p in items] for sid, items in papers.items()},
                         {"section": ["r1"], "first": ["r2"], "second": ["r3"]})
        self.assertEqual(papers["first"][0]["evidence"]["text"], rows[1][2] + rows[1][3])
        from survey_expansion import _supports_placement
        self.assertFalse(_supports_placement((nodes[2], papers["second"][0]["evidence"], None, None),
                         self.references[2], {"title": self.references[2]["title"], "text": "An unrelated study."}))

    def test_section_supplements_skip_exact_citations_already_on_descendants(self):
        from survey_expansion import _references_by_topic
        quote = {"sectionId": "models", "page": 4, "blockIndex": 7, "kind": "text",
                 "text": "Transformer models were proposed in [1]."}
        other = dict(quote, text="The survey also evaluates alternative training regimes for [1].")
        independent = dict(quote, text="Visual training methods are evaluated in [2].")

        def topic(nid, parent, papers):
            return {"id": nid, "parentId": parent, "label": nid, "papers": papers}

        original = {"referenceId": "r1", "evidence": quote}
        chapter = topic("chapter", None, [])
        middle = topic("section", "chapter", [dict(original, origin="supplement")])
        first = topic("method A", "section", [original])
        second = topic("method B", "section", [])
        tree = {"structure": "synthesized", "nodes": [middle, first, second, chapter]}
        placements = [("r1", (n, quote, None, None)) for n in (chapter, middle, second)]
        placements += [("r1", (chapter, other, None, None)), ("r2", (middle, independent, None, None))]
        with patch("survey_expansion._body_placements", return_value=placements):
            rows, choices, _ = _references_by_topic(tree, None, {r["id"]: r for r in self.references})
        self.assertEqual({nid: {rid: row["evidence"] for rid, row in papers.items()} for nid, papers in rows.items()},
                         {"chapter": {"r1": other}, "section": {"r2": independent},
                          "method A": {"r1": quote}, "method B": {"r1": quote}})
        self.assertEqual({n["id"]: ev for n, ev, _, _ in choices["r1"]},
                         {"chapter": other, "method A": quote, "method B": quote})
        self.assertEqual([(n["id"], ev) for n, ev, _, _ in choices["r2"]], [("section", independent)])

    def test_offline_memberships_keep_printed_order_and_per_leaf_evidence(self):
        refs = self.references
        refs[1]["number"] = "2"
        blocks = self.reader["sections"][0]["blocks"]
        # Two locally cited uses of the same study in different leaf categories.
        quote = "This work measures novel facts at the knowledge boundary [2]."
        blocks.append({"type":"text","page":8,"block_index":4,"text":quote})
        self.reader["sections"][0]["references"][0]["quotes"].append({"page":8,"block_index":4,"text":quote})
        unrelated = "These studies compared against PipeCheck [3]."
        blocks.append({"type":"text","page":8,"block_index":5,"text":unrelated})
        self.reader["sections"][0]["references"].append({"id":"r3","number":3,"quotes":[
            {"page":8,"block_index":5,"text":unrelated}]})
        self.reader["sections"][0]["references"][1]["quotes"] = []
        (self.folder / "reader.json").write_text(json.dumps(self.reader))
        first = self.map["nodes"][0]
        first["parentId"] = "root"
        first["papers"][0]["evidence"]["text"] = "Data Bias · Lin et al. [1]"
        other = dict(first,id="other",label="Knowledge Boundary",papers=[])
        root = dict(first,id="root",label="Hallucination causes",parentId=None,papers=[])
        self.map["nodes"] = [root,first,other]
        with patch("survey_expansion.read_paper_sources", side_effect=AssertionError), patch("survey_expansion._ask", side_effect=AssertionError):
            result = expand_survey_map(self.folder,self.map)
            self.assertEqual(expand_survey_map(self.folder,result), result)
        root, data, boundary = result["nodes"]
        self.assertEqual(root["papers"], [])
        self.assertEqual([(p["referenceId"],p["origin"]) for p in data["papers"]], [("r1","figure"),("r2","supplement")])
        self.assertEqual(data["papers"][0]["citationLabel"], "Lin et al.")
        self.assertEqual([p["number"] for p in data["papers"]], [1,2])
        self.assertEqual([p["referenceId"] for p in boundary["papers"]], ["r2"])
        self.assertEqual(boundary["papers"][0]["evidence"]["page"],8)
        self.assertEqual((result["expansion"]["addedPapers"],result["expansion"]["addedAssignments"]),(1,2))

    def test_background_borrowing_and_task_examples_excluded_from_leaf(self):
        section = self.reader["sections"][0]
        examples = [
            "The content originates from benchmark models such as ExampleLM [4].",
            "This method is compared against ExampleLM [5].",
            "When confronted with challenges like long-form question answering [6], traditional retrieval may fall short.",
            "Drawing inspiration from [7], they introduce a novel technique to reduce data bias.",
            "Since the system is only accessible via API calls [8], bias is difficult to measure.",
            "Due to licensing restrictions [9], many corpora are unavailable for bias research.",
            "Previous work [10] identifies the causes of data bias and its effect on memorization.",
            "Data bias (DB) [11] is discussed in the following analysis.",
        ]
        for number, quote in enumerate(examples, 4):
            section["blocks"].insert(number-2, {"type":"text","page":7,"block_index":number,"text":quote})
            section["references"].append({"id":f"r{number}","number":number,"quotes":[
                {"page":7,"block_index":number,"text":quote}]})
            self.references.append({"id":f"r{number}","number":number,"title":f"Paper {number}"})
        (self.folder / "reader.json").write_text(json.dumps(self.reader))
        result = expand_survey_map(self.folder,self.map)
        self.assertEqual([p["referenceId"] for p in result["nodes"][0]["papers"]], ["r1","r2","r10","r11"])

    def test_repeated_section_labels_only_receive_their_own_citation(self):
        sections, nodes = [], []
        for i, (chapter, heading) in enumerate([("生成模型", "第二节 误差分析"), ("检索模型", "第三节：误差分析")], 1):
            root = f"chapter-{i}"
            sid = f"analysis-{i}"
            sections.append({"id":root, "title":f"第{i}章 {chapter}", "level":1, "blocks":[]})
            quote = f"作者评估了误差分析的可靠性 [{i}]。"
            evidence = {"kind":"text", "sectionId":sid, "page":i, "blockIndex":i, "text":quote}
            sections.append({"id":sid, "parent_id":root, "level":2, "title":heading,
                             "blocks":[{"type":"text", "page":i, "block_index":i, "text":quote}],
                             "references":[{"id":f"r{i}", "number":i,
                                 "quotes":[{"page":i, "block_index":i, "text":quote}]}]})
            nodes.extend([{"id":root, "label":chapter, "parentId":None, "evidence":[evidence], "papers":[]},
                          {"id":sid, "label":"误差分析", "parentId":root, "evidence":[evidence], "papers":[]}])
        self.reader["sections"] = sections
        (self.folder / "reader.json").write_text(json.dumps(self.reader))

        def assignments(tree):
            result = expand_survey_map(self.folder, {"nodes":tree, "structure":"synthesized"})
            return [(n["id"], [(p["referenceId"], p["evidence"]["sectionId"]) for p in n["papers"]])
                    for n in result["nodes"] if n["papers"]]

        # Each chapter has just one supported subheading, so its paper appears
        # directly on that chapter and still cites the original subsection.
        self.assertEqual(assignments(nodes), [("chapter-1", [("r1", "analysis-1")]),
                                              ("chapter-2", [("r2", "analysis-2")])])
        self.assertEqual(assignments(nodes[:2]), [("chapter-1", [("r1", "analysis-1")])])

    def test_reference_card_title_year_from_bibliography(self):
        from survey_expansion import _paper_row
        paper = self.map["nodes"][0]["papers"][0]
        ref = dict(number="1", title="Beyond 1984", entry="[1] A. Author. 2021. Beyond 1984. In Proceedings of ACL.")
        row = _paper_row(paper, "figure", ref)
        self.assertEqual((row["number"],row["title"],row["year"]), (1,"Beyond 1984",2021))
        ref["entry"] = "[1] A. Author. Beyond 1984."
        self.assertIsNone(_paper_row(paper,"figure",ref)["year"])
        ref = dict(number="1",title="How Large?. In FAccT ’21: Proceedings",publication_year=2021)
        self.assertEqual(_paper_row(paper,"figure",ref)["title"], "How Large?")
