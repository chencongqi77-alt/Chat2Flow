import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from milestone_notes import _note, _prepare_sources, milestone_notes
from survey_paper_sources import paper_link_signature
from survey_map_jobs import _origin_evidence, _reading_context


class TreeEvidenceTests(unittest.TestCase):
    def test_notes_are_bound_to_each_paper_and_reused_after_switching_topic(self):
        facts = "We introduce a benchmark of 400 questions about past events."
        passage = {"kind": "text", "page": 2, "blockIndex": 5, "text": "Beta checks individual atomic claims.", "sectionId": "s"}
        papers = [
            {"referenceId": "a", "title": "Alpha", "evidence": {**passage, "kind": "figure"},
             "findings": [{"text": facts, "url": "https://example.org/alpha"}]},
            {"referenceId": "b", "title": "Beta", "evidence": passage},
        ]
        survey = {"status": "ready", "nodes": [{"papers": papers}]}
        items = [{"id": "a", "headline": "用历史问题评测回答", "text": "构建包含四百道历史事件问题的评测集。", "source": 1, "quote": "benchmark of 400 questions"},
                 {"id": "unknown", "headline": "逐条检查原子陈述", "text": "研究对拆出的原子陈述逐一检查。", "source": 1, "quote": "individual atomic claims"},
                 {"id": "b", "headline": "用历史问题评测回答", "text": "构建包含四百道历史事件问题的评测集。", "source": 1, "quote": "benchmark of 400 questions"}]
        answer = {"finish_reason": "stop", "message": {"content": json.dumps({"items": items})}}
        with tempfile.TemporaryDirectory() as tmp, patch("aliyun.configured", return_value=True), patch("aliyun.chat_choice",return_value=answer) as ask:
            result = milestone_notes(Path(tmp), survey, ["a","b","wrong"])
            self.assertEqual(set(result), {"a"})
            self.assertEqual(result["a"]["url"], papers[0]["findings"][0]["url"])
            self.assertEqual(milestone_notes(Path(tmp), survey, ["a"]), result)
            ask.assert_called_once()
            items[-1].update(headline="逐条检查原子陈述", text="研究把判断放在单个原子陈述的层面。", quote="Beta checks individual atomic claims")
            answer["message"]["content"] = json.dumps({"items": items})
            bound = milestone_notes(Path(tmp), survey, ["b"])["b"]["source"]
            self.assertEqual(bound, {**passage, "text": "Beta checks individual atomic claims"})

    def test_original_method_and_later_use_have_separate_quotes_and_locations(self):
        finding = {"text": "We interpret dropout as approximate Bayesian inference in deep Gaussian processes.",
                   "url": "https://example.org/dropout"}
        later = "Smith et al. [106] use Monte Carlo Dropout [92] to estimate translation uncertainty."
        nodes = [{"id": "a", "parentId": None, "label": "Detection", "papers": []},
                 {"id": "b", "parentId": "a", "label": "Faithfulness", "papers": [
                     {"referenceId": "ref-0092", "title": "Dropout", "number": 92, "citationLabel": "Gal",
                      "findings": [finding], "evidence": {"kind": "figure"}}]}]
        citations = {"sections": {"s": [{"id": "ref-0092", "quotes": [{"page": 16, "blockIndex": 143, "text": later}]}]}}
        item = {"id": "ref-0092", "headline": "给随机失活训练一个概率解释",
                "text": "原研究将随机失活训练解释为近似贝叶斯推断。",
                "source": 1, "quote": "approximate Bayesian inference in deep Gaussian processes",
                "context": {"text": "随后，Smith 等用这一方法估计翻译的不确定性。", "source": 2, "quote": later}}
        # The compatible endpoint sometimes returns the items array directly.
        reply = {"finish_reason": "stop", "message": {"content": json.dumps([item])}}
        with tempfile.TemporaryDirectory() as tmp, patch("aliyun.configured", return_value=True), \
                patch("milestone_notes.reading_citations", return_value=citations), \
                patch("aliyun.chat_choice", return_value=reply) as ask:
            folder = Path(tmp)
            (folder / "reader.json").touch()
            survey = {"title": "Detecting hallucinations", "status": "ready", "nodes": nodes}
            note = milestone_notes(folder, survey, ["ref-0092"])["ref-0092"]
            packet, = json.loads(ask.call_args.args[2])["papers"]
            self.assertEqual(packet["branches"], [["Detection", "Faithfulness"]])
            self.assertEqual(packet["citation"], {"number": 92, "name": "Gal"})
            self.assertEqual([s["type"] for s in packet["sources"]], ["original", "survey"])
            self.assertEqual(note["headline"], item["headline"])
            self.assertEqual(note["url"], finding["url"])
            self.assertEqual(note["text"], item["text"] + item["context"]["text"])
            self.assertEqual(note["context"]["source"]["page"], 16)
            self.assertEqual(note["context"]["quote"], later)
            self.assertEqual(milestone_notes(folder, survey, ["ref-0092"]), {"ref-0092": note})
            ask.assert_called_once()

    def test_reference_specific_clauses_and_reference_matched_abstract(self):
        deep = {"type": "survey", "text": "Xiao [333] observed a correlation between hallucinations and predictive uncertainty, which is estimated by deep ensembles [156]."}
        options = {"type": "survey", "text": "Build data for tuning, either by rule-based perturbation [79, 152, 266] or generation [389]."}
        self.assertEqual(_prepare_sources([deep], None, 156)[0]["text"],
                         "predictive uncertainty, which is estimated by deep ensembles [156].")
        self.assertTrue(_prepare_sources([options], None, 152)[0]["text"].endswith("perturbation [79, 152, 266]"))
        paper = {"referenceId": "a", "title": "Evaluating Summaries by Reranking", "number": 82,
                 "evidence": {"kind": "text", "page": 8, "text": "Many studies [82, 208] train classifiers."}}
        survey = {"status": "ready", "nodes": [{"papers": [paper]}]}
        url = "https://aclanthology.org/P19-1213/"
        ref = {"title": paper["title"], "url": url, "alternateUrls": []}
        signature = paper_link_signature(ref)
        abstract = {"kind": "abstract", "title": ref["title"], "url": url,
                    "text": "We use entailment when reranking alternative predicted summaries."}
        reply = {"finish_reason": "stop", "message": {"content": '{"items": []}'}}
        with tempfile.TemporaryDirectory() as tmp, patch("aliyun.configured", return_value=True), \
                patch("milestone_notes.reading_citations", return_value={"references": {"a": ref}, "sections": {}}), \
                patch("aliyun.chat_choice", return_value=reply) as ask:
            folder = Path(tmp)
            (folder / "reader.json").touch()
            cache = folder / "survey-paper-sources"
            cache.mkdir()
            (cache / (signature + ".json")).write_text(json.dumps({"signature": signature, "source": abstract}))
            milestone_notes(folder, survey, ["a"])
            packet, = json.loads(ask.call_args.args[2])["papers"]
            self.assertEqual(packet["sources"], [{"source": 1, "role": "contribution", "type": "authored abstract", "text": abstract["text"]}])

    def test_rejects_unusable_headlines_and_unverified_additional_attribution(self):
        source = {"type": "original", "role": "contribution", "text": "We check consistency with relation tuples.", "url": "https://example.org/a"}
        record = {"title": "检查事实一致性", "sources": [source]}
        item = {"headline": "用关系元组比对事实", "text": "研究人员抽取关系元组并据此检查事实一致性。",
                "source": 1, "quote": "check consistency with relation tuples"}
        self.assertIsNotNone(_note(item, record))
        for invalid in [
            {**item, "headline": None}, {**item, "headline": "A paper about tuples"},
            {**item, "headline": record["title"]}, {**item, "text": item["headline"] + "。"},
            {**item, "quote": "consistency"}, {**item, "source": True},
            {**item, "text": item["text"] + "随后，有人用它评估摘要。"},
            {**item, "text": item["text"] + "随后该方法被用于翻译评估。"},
        ]:
            with self.subTest(invalid=invalid):
                self.assertIsNone(_note(invalid, record))
        sequence = {**item, "text": "工作流先检索证据，随后在修订阶段检测并修正回答。"}
        self.assertEqual(_note(sequence, record)["text"], sequence["text"])
        for extra in [{"source": 1, "quote": item["quote"]}, {"source": 2, "quote": "from a different paper"}]:
            self.assertEqual(_note({**item, "context": extra}, record), _note(item, record))

    def test_figure_only_and_explicitly_insufficient_evidence(self):
        paper = {"referenceId": "a", "title": "A Title", "evidence": {"kind": "figure", "page": 8, "text": "A Title"}}
        survey = {"status": "ready", "nodes": [{"papers": [paper]}]}
        reply = {"finish_reason": "stop", "message": {"content": json.dumps({"items": [{"id": "a", "status": "insufficient"}]})}}
        with tempfile.TemporaryDirectory() as tmp, patch("aliyun.configured", return_value=True), \
                patch("aliyun.chat_choice", return_value=reply) as ask:
            folder = Path(tmp)
            self.assertEqual(milestone_notes(folder, survey, ["a"]), {})
            ask.assert_not_called()
            paper["evidence"] = {"kind": "text", "page": 8, "text": "See also this and related studies [92]."}
            self.assertEqual(milestone_notes(folder, survey, ["a"]), {})
            self.assertEqual(milestone_notes(folder, survey, ["a"]), {})
            ask.assert_called_once()
            # Changed evidence changes the cache signature and prompts a fresh read.
            paper["evidence"]["text"] = "Gal et al. developed a new method."
            self.assertEqual(milestone_notes(folder, survey, ["a"]), {})
            self.assertEqual(ask.call_count, 2)

    def test_origin_candidates_can_come_from_other_sections(self):
        blocks = [
            {"type":"text", "page":3, "block_index":2, "text":"Sparse retrieval was first introduced in 2001."},
            {"type":"text", "page":3, "block_index":3, "text":"Sparse retrieval models were benchmarked in 2006."},
        ]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "reader.json"
            path.write_text(json.dumps({"sections":[{"id":"history", "title":"Introduction", "blocks":blocks},
                             {"id":"bib", "title":"References", "blocks":blocks}]}))
            _, candidates = _reading_context(path, path.stat().st_size, path.stat().st_mtime_ns)
            hits = _origin_evidence("Sparse Retrieval (§2)", candidates)["originEvidence"]
            self.assertEqual([(e["sectionId"],e["page"],e["blockIndex"]) for e in hits], [("history",3,2)])
            self.assertFalse(_origin_evidence("Transformer", candidates))
