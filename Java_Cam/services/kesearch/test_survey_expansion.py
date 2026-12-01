import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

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

        self.assertEqual(assignments(nodes), [("analysis-1", [("r1", "analysis-1")]),
                                              ("analysis-2", [("r2", "analysis-2")])])
        self.assertEqual(assignments(nodes[:2]), [("analysis-1", [("r1", "analysis-1")])])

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
