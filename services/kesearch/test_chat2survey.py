import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

import chat2survey as workflow
from deal_survey.server import RequestError
from report_evidence import SurveyMaterial


QUESTIONS = [
    {"id": "Q1", "question": "过滤会遗漏什么？", "terms": ["filter"], "nodes": []},
    {"id": "Q2", "question": "是否有准确率数字？", "terms": ["accuracy"], "nodes": []},
]
BRIEF = {"topic": "过滤", "intent": "比较代价", "survey": "Survey"}
SPEC = {"title": "用过滤压低噪声", "goal": "解释代价", "questionIds": ["Q1"], "evidenceIds": ["E1"]}
GAP = {"questionId": "Q2", "description": "未给出准确率数值。"}
ISSUE = {"sectionId": "S1", "questionId": "Q1", "dimension": "citation", "reason": "原文说可能遗漏证据。",
         "terms": ["discard relevant"], "paragraphs": [0], "tableRows": []}


def paragraph(text, *ids):
    return {"text": text, "evidenceIds": list(ids)}


def checked(payload, result):
    keys = [p["paragraphKey"] for section in payload["sections"] for p in section["paragraphs"]]
    keys.extend(r["rowKey"] for section in payload["sections"] for r in section.get("table", {}).get("rows", []))
    return {"checks": dict.fromkeys(keys, "ok"), **result}


class WorkflowTest(TestCase):
    def test_source_card_uses_exact_markdown_and_only_citations_in_its_own_span(self):
        with TemporaryDirectory() as temp:
            folder = Path(temp)
            folder.joinpath("cloud").mkdir()
            quote = "A filter can mistakenly discard relevant passages according to Smith [1]."
            bad = "A reader-only paragraph with no matching original Markdown passage."
            other = "A second passage ends with a different citation [2]."
            def ref(i, txt, idx):
                return {"id": f"ref-{i}", "number": i, "title": f"Filter research {i}",
                        "entry": f"[{i}] Smith. Filter research {i}. 2020.",
                        "quotes": [{"text": txt, "page": 2, "block_index": idx}]}
            refs = [ref(1, quote, 0), ref(2, other, 2)]
            reader = {"title": "Filter survey", "pages": 2, "references": refs, "sections": [
                {"id": "sec", "title": "Filtering", "level": 1, "blocks": [
                    {"block_index": i, "page": 2, "type": "text", "text": text}
                    for i, text in enumerate([quote, bad, other])], "references": refs}]}
            folder.joinpath("cloud/full.md").write_text(quote + "\n\n" + other)
            folder.joinpath("reader.json").write_text(json.dumps(reader))
            material = SurveyMaterial(folder, {"nodes": []})
            self.assertEqual(len(material.spans), 2)
            key, = material.search(QUESTIONS[0])
            card = material.card(key, "过滤会丢失相关材料。", ["Q1"])
            self.assertEqual((card["quote"], card["page"], card["blockIndex"]), (quote, 2, 0))
            self.assertEqual([p["id"] for p in card["papers"]], ["ref-1"])

    def test_invalid_reference_ids_cannot_be_persisted(self):
        model = object.__new__(workflow.ReportModel)
        model.model = "test"
        fake = {"finish_reason": "stop", "message": {"content": json.dumps(
            {"paragraphs": [paragraph("编造的断言", "E999")]})}}
        with patch("aliyun.chat_choice", return_value=fake) as calls, self.assertRaises(RequestError) as error:
            workflow.draft(model, BRIEF, [], {"id": "S1", **SPEC}, {"E1": {"quote": "Original text"}})
        self.assertEqual(calls.call_count, 2)
        self.assertEqual(error.exception.status, 502)

    def test_draft_puts_evidence_in_citation_fields_once(self):
        def ask(stage, payload, decode, *args):
            return decode({"paragraphs": [paragraph("过滤可能误删证据 [E1]。原书引用 [23]。", "E1")],
                           "table":{"headers":["方法", "风险"], "rows":[
                               {"cells":["过滤", "误删 [E1](#e1)"], "evidenceIds":["E1"]}]}})

        result = workflow.draft(ask, BRIEF, [], {"id":"S1", **SPEC}, {"E1":{"id":"E1","quote":"Original text"}})
        self.assertEqual(result["paragraphs"], [paragraph("过滤可能误删证据。原书引用 [23]。", "E1")])
        self.assertEqual(result["table"]["rows"][0]["cells"], ["过滤", "误删"])

    def test_empty_material_is_a_researched_gap(self):
        def ask(stage, payload, decode, *args):
            self.assertEqual(stage, workflow.OUTLINE)
            return decode({"title": "过滤", "sections": [],
                           "gaps": [{"questionId": "Q1", "description": "没有比较实验。"}, GAP]})
        retrieve = Mock(return_value=[])
        report = workflow.write_report(ask, BRIEF, QUESTIONS, [], retrieve)
        retrieve.assert_called_once()
        self.assertEqual(report["review"]["retrievedAgain"], ["Q1", "Q2"])
        self.assertFalse(report["sections"])
        self.assertEqual(len(report["gaps"]), 2)

    def test_repair_retrieves_new_originals_and_rechecks_only_rewritten_answers(self):
        extra = [{"id": "E2", "questionIds": ["Q1", "Q2"], "quote": "The measured accuracy was 70%."}]
        reviews = iter([{"issues": [ISSUE]}, {"issues": [], "resolvedGaps": [{"index": 0, "evidenceId": "E2", "quote": "The measured accuracy was 70%.", "value": "70%"}]}])
        def ask(stage, payload, decode, *args):
            if stage == workflow.OUTLINE:
                return decode({"title": "过滤与召回", "sections": [SPEC], "gaps": [GAP]})
            if stage == workflow.CHECK:
                return decode({"verdict": "supported"})
            if stage == workflow.REVIEW:
                return decode(checked(payload, next(reviews)))
            self.assertEqual(stage, workflow.WRITE)
            if not payload["revision"]:
                return decode({"paragraphs": [paragraph("断言没有损失。", "E1")]})
            return decode({"paragraphs": [paragraph("在该实验下准确率为70%。", "E2")]})
        retrieve = Mock(return_value=extra)
        report = workflow.write_report(ask, BRIEF, QUESTIONS, [{"id": "E1", "questionIds": ["Q1"], "quote": "An original statement with a verifiable location."}], retrieve)
        self.assertIn("discard relevant", retrieve.call_args.args[0][0]["terms"])
        self.assertEqual(report["review"]["revisedSections"], ["S1", "S2"])
        self.assertFalse(report["gaps"])
        self.assertEqual(report["sections"][1]["paragraphs"][0]["evidenceIds"], ["E2"])

    def test_failed_second_citation_check_removes_the_unsupported_paragraph(self):
        def ask(stage, payload, decode, *args):
            if stage == workflow.OUTLINE:
                return decode({"title": "噪声过滤", "sections": [SPEC], "gaps": [GAP]})
            if stage == workflow.CHECK:
                return decode({"verdict": "supported"})
            if stage == workflow.REVIEW:
                return decode(checked(payload, {"issues": [ISSUE]}))
            return decode({"paragraphs": [paragraph("虚构的数字。", "E1"), paragraph("有证据的描述。", "E1")]})
        report = workflow.write_report(ask, BRIEF, QUESTIONS, [{"id": "E1", "questionIds": ["Q1"], "quote": "An original statement with a verifiable location."}], lambda *_: [])
        self.assertEqual(report["sections"][0]["paragraphs"], [paragraph("有证据的描述。", "E1")])
        self.assertEqual(report["gaps"], [GAP])

    def test_invalid_flow_order_is_withheld_without_losing_supported_prose(self):
        def ask(stage, payload, decode, *args):
            if stage == workflow.OUTLINE:
                return decode({"title": "检索", "sections": [SPEC], "gaps": [GAP]})
            if stage == workflow.CHECK:
                return decode({"verdict": "supported"})
            if stage == workflow.REVIEW:
                return decode(checked(payload, {"issues": [{**ISSUE, "paragraphs": [], "flowInvalid": True}]}))
            return decode({"paragraphs": [paragraph("单独操作有依据。", "E1")], "flow": {"steps": [
                paragraph("查询", "E1"), paragraph("生成", "E1")]}})
        report = workflow.write_report(ask, BRIEF, QUESTIONS, [{"id": "E1", "questionIds": ["Q1"], "quote": "An original statement with a verifiable location."}], lambda *_: [])
        self.assertNotIn("flow", report["sections"][0])
        self.assertEqual(len(report["sections"][0]["paragraphs"]), 1)
        self.assertEqual(report["review"]["revisedSections"], ["S1"])

    def test_unanswered_question_is_not_inferred_from_evidence_on_an_adjacent_task(self):
        def ask(stage, payload, decode, *args):
            if stage == workflow.OUTLINE:
                return decode({"title": "过滤", "sections": [SPEC], "gaps": [{**GAP, "coverage": "none"}]})
            if stage == workflow.CHECK:
                return decode({"verdict": "supported"})
            if stage == workflow.REVIEW:
                return decode(checked(payload, {"issues": [], "resolvedGaps": []}))
            return decode({"paragraphs": [paragraph("具体条件下的结果。", payload["sources"][0]["id"])]})
        more = [{"id": "E2", "questionIds": ["Q2"], "quote": "Accuracy in a different setting."}]
        report = workflow.write_report(ask, BRIEF, QUESTIONS, [{"id": "E1", "questionIds": ["Q1"], "quote": "An original statement with a verifiable location."}], lambda *_: more)
        self.assertEqual([s["id"] for s in report["sections"]], ["S1"])
        self.assertEqual(report["gaps"], [GAP])

    def test_gap_needs_direct_proof_used_in_the_report(self):
        proof = "The measured accuracy was 70%."
        cards = [{"id": "E1", "questionIds": ["Q1"], "quote": "Filtering may discard relevant passages."},
                 {"id": "E2", "questionIds": ["Q2"], "quote": proof}]
        more = [{"id": "E3", "questionIds": ["Q2"], "quote": "The study varied the retrieval setup."}]

        def ask(stage, payload, decode, *args):
            if stage == workflow.OUTLINE:
                return decode({"title": "过滤", "sections": [SPEC], "gaps": [GAP]})
            if stage == workflow.REVIEW:
                return decode(checked(payload, {"issues": [], "resolvedGaps": [
                    {"index": 0, "evidenceId": "E2", "quote": proof}]}))
            return decode({"paragraphs": [paragraph("报告中的正文。", payload["sources"][0]["id"])]})

        report = workflow.write_report(ask, BRIEF, QUESTIONS, cards, lambda *_: more)
        self.assertEqual([s["id"] for s in report["sections"]], ["S1"])
        self.assertEqual(report["gaps"], [GAP])

    def test_planning_accepts_only_existing_navigation_hints_without_losing_questions(self):
        navigation = {"concepts": [{"id": "node-fcd541", "label": "Filter", "parent": None}]}
        def ask(stage, payload, decode):
            self.assertEqual(payload["concepts"][0]["id"], "N1")
            return decode({"questions": [{**q, "nodes": ["N1", "section-022"]} for q in QUESTIONS]})
        planned = workflow.plan(ask, BRIEF, navigation)
        self.assertEqual(planned[0]["nodes"], ["node-fcd541"])

    def test_planning_does_not_accept_an_invented_numeric_metric(self):
        brief = {**BRIEF, "intent": "是否有适用所有任务的过滤阈值？"}

        def ask(stage, payload, decode):
            return decode({"questions": [QUESTIONS[0], {**QUESTIONS[1], "focus": "过滤阈值",
                            "needsValue": True, "valueRequested": "置信区间"}]})

        with self.assertRaisesRegex(workflow.FormatError, "original quantitative request"):
            workflow.plan(ask, brief, {"concepts": []})

    def test_unverified_method_specific_cost_is_removed_from_the_comparison(self):
        card = {"id": "E1", "questionIds": ["Q1"], "quote": "Some strategies require an additional model."}

        def ask(stage, payload, decode, *args):
            if stage == workflow.OUTLINE:
                return decode({"title": "过滤", "sections": [SPEC], "gaps": [GAP]})
            if stage == workflow.REVIEW:
                row = payload["sections"][0]["table"]["rows"][0]
                self.assertIn("Some strategies", row["sources"][0]["quote"])
                return decode({"checks": {"S1.P0": "ok", row["rowKey"]: {"reason": "开销没有归给方案 A。"}}, "issues": []})
            return decode({"paragraphs": [paragraph("部分策略会使用额外模型。", "E1")],
                           "table": {"headers": ["方案", "代价"], "rows": [
                               {"cells": ["方案 A", "使用额外模型"], "evidenceIds": ["E1"]}]}})

        report = workflow.write_report(ask, BRIEF, QUESTIONS, [card], lambda *_: [])
        self.assertNotIn("table", report["sections"][0])
        self.assertEqual(report["sections"][0]["paragraphs"], [paragraph("部分策略会使用额外模型。", "E1")])

    def test_final_check_recovers_separately_supported_methods_from_a_mixed_claim(self):
        original = "Encoder A uses both left and right context. Decoder B uses only the preceding tokens."
        card = {"id": "E1", "questionIds": ["Q1"], "quote": original}
        section = {"id": "S1", "title": "上下文可见性", "questionIds": ["Q1"],
                   "paragraphs": [paragraph("A 和 B 的可见性不同，所以 A 一定更快。", "E1")]}
        flags = [{**ISSUE, "reason": "原文没有速度比较。"}]

        def ask(stage, payload, decode, *args):
            self.assertEqual(stage, workflow.CHECK)
            self.assertEqual(payload["priorIssues"], ["原文没有速度比较。"])
            self.assertEqual(list(payload["sources"][0]["spans"]), ["T0", "T1"])
            return decode({"verdict": "narrow", "reason": "保留可见性差异。", "keep": {
                "text": "A 使用左右文，B 只使用已经出现的词。", "evidenceId": "E1", "spans": ["T0", "T1"]}})

        issue, = workflow._confirm_mixed_claims(ask, [section], [card], flags)
        self.assertEqual(issue["keep"]["text"], "A 使用左右文，B 只使用已经出现的词。")

    def test_incomplete_global_review_verifies_only_missing_claims_by_section(self):
        card = {"id": "E1", "questionIds": ["Q1"], "quote": "The encoder reads left and right context."}
        original = paragraph("编码器读取左右文。", "E1")
        section = {"id": "S1", "title": "上下文", "questionIds": ["Q1"],
                   "paragraphs": [paragraph("编码器提升算力效率。", "E1"), original],
                   "table": {"headers": ["组件", "可见性"], "rows": [
                       {"cells": ["编码器", "左右文"], "evidenceIds": ["E1"]}]}}

        def ask(stage, payload, decode, *args):
            if stage == workflow.REVIEW:
                return decode({"checks": {"S1.P0": {"reason": "没有算力比较。"}}, "issues": [
                    {"questionId": "Q2", "dimension": "coverage", "reason": "需要查找准确率。", "terms": ["accuracy"]}]})
            self.assertEqual(stage, workflow.VERIFY)
            self.assertEqual([p["paragraphKey"] for p in payload["paragraphs"]], ["S1.P1"])
            self.assertEqual([row["rowKey"] for row in payload["tableRows"]], ["S1.R0"])
            return decode({"checks": {"S1.P0": "ok", "S1.P1": "ok", "S1.R0": "ok"}})

        issues, _ = workflow.review(ask, BRIEF, QUESTIONS, [section], [card], [])
        self.assertEqual([(i["sectionId"], i["dimension"], i["paragraphs"]) for i in issues],
                         [("S1", "citation", [0]), (None, "coverage", [])])

    def test_confirming_support_can_clear_missing_check_but_not_actual_error(self):
        card = {"id": "E1", "questionIds": ["Q1"], "quote": "The encoder reads left and right context."}
        section = {"id": "S1", "title": "上下文", "questionIds": ["Q1"],
                   "paragraphs": [paragraph("编码器读取左右文。", "E1")]}
        absent = {**ISSUE, "unchecked": True}
        explicit = {**ISSUE, "reason": "正文重复归错公式。"}
        def ask(stage, payload, decode, *args):
            self.assertEqual(stage, workflow.CHECK)
            return decode({"verdict": "supported"})

        self.assertEqual(workflow._confirm_mixed_claims(ask, [section], [card], [absent]), [])
        self.assertEqual(workflow._confirm_mixed_claims(ask, [section], [card], [explicit, absent]), [explicit])

    def test_antecedent_context_does_not_salvage_a_claim_outside_section_scope(self):
        context = "Lee et al. introduced temperature sampling to improve source attribution."
        quote = "Specifically, the algorithm compares distributions to adjust the sampling temperature."
        card = {"id": "E1", "questionIds": ["Q1"], "quote": quote, "sourceContext": context}
        section = {"id": "S1", "title": "长上下文中部的证据利用", "questionIds": ["Q1"],
                   "paragraphs": [paragraph("这种解码方法能解决长上下文中部证据利用问题。", "E1")]}

        def ask(stage, payload, decode, *args):
            self.assertEqual(stage, workflow.CHECK)
            self.assertEqual(payload["sectionTitle"], section["title"])
            self.assertEqual(payload["questions"], QUESTIONS[:1])
            self.assertEqual(payload["sources"][0]["sourceContext"], context)
            return decode({"verdict": "narrow", "onTopic": False, "reason": "采样温度的归因实验未验证位置偏差。",
                           "keep": {"text": "该算法比较分布后调整采样温度。", "evidenceId": "E1", "spans": ["T0"]}})

        issue, = workflow._confirm_mixed_claims(ask, [section], [card], [], QUESTIONS)
        self.assertNotIn("keep", issue)
        self.assertEqual(issue["paragraphs"], [0])

    def test_final_recovery_preserves_pfm_operations_when_mixed_paragraph_is_removed(self):
        questions = [{**QUESTIONS[0], "question": "BERT 和 GPT 分别预测什么？"}, QUESTIONS[1]]
        card = {"id": "E1", "questionIds": ["Q1"], "quote": (
            "BERT predicts masked words with bidirectional context. GPT predicts the next word from preceding words.")}
        issue = {**ISSUE, "reason": "原文没有速度排名。"}
        row = {"questionId": "Q1", "evidenceId": "E1", "onTopic": True}

        def ask(stage, payload, decode, *args):
            if stage == workflow.OUTLINE:
                return decode({"title": "预训练目标", "sections": [SPEC], "gaps": [GAP]})
            if stage == workflow.WRITE:
                return decode({"paragraphs": [paragraph("BERT 预测掩码词，GPT 据前文预测后续词，因此 GPT 一定更快。", "E1")]})
            if stage == workflow.REVIEW:
                return decode(checked(payload, {"issues": [issue]}))
            if stage == workflow.CHECK:
                return decode({"verdict": "drop", "reason": "移除无依据的速度结论。"})
            self.assertEqual(stage, workflow.RECOVER)
            self.assertEqual(payload["questions"], [{"id": "Q1", "question": "BERT 和 GPT 分别预测什么？"}])
            self.assertEqual(list(payload["sources"][0]["spans"]), ["T0", "T1"])
            return decode({"claims": [
                {**row, "spanIds": ["T0"], "text": "BERT 利用双向上下文预测被遮盖的词。"},
                {**row, "spanIds": ["T1"], "text": "GPT 根据前文预测下一个词。"},
                {**row, "spanIds": ["T8"], "text": "GPT 的生成速度更快。"},
                {**row, "spanIds": ["T1"], "text": "GPT 预测下一个词。原文证明它更快。"}]})

        report = workflow.write_report(ask, BRIEF, questions, [card], lambda *_: [])
        self.assertEqual(report["sections"][0]["paragraphs"], [
            paragraph("BERT 利用双向上下文预测被遮盖的词。", "E1"), paragraph("GPT 根据前文预测下一个词。", "E1")])
        self.assertEqual(report["gaps"], [GAP])
        self.assertEqual(report["review"]["recoveredSections"], ["S1"])

    def test_keeps_verified_half_of_a_mixed_claim_using_only_its_own_source(self):
        quote = "The method writes reading notes before it generates an answer."
        unrelated = "A separate post-editor may introduce delays."
        cards = [{"id": "E1", "questionIds": ["Q1"], "quote": quote},
                 {"id": "E2", "questionIds": ["Q1"], "quote": unrelated}]
        def ask(stage, payload, decode, *args):
            if stage == workflow.OUTLINE:
                return decode({"title": "笔记", "sections": [SPEC], "gaps": [GAP]})
            if stage == workflow.CHECK:
                return decode({"verdict": "supported"})
            if stage == workflow.REVIEW:
                part = payload["sections"][0]["paragraphs"][0]
                self.assertEqual([s["quote"] for s in part["sources"]], [quote])
                self.assertNotIn(unrelated, json.dumps(payload))
                return decode({"checks": {part["paragraphKey"]: {
                    "reason": "生成前的笔记不是生成后的编辑。", "terms": ["reading notes"],
                    "keep": {"text": "模型先生成阅读笔记，再作答。", "evidenceId": "E1", "quote": quote}}},
                    "issues": []})
            return decode({"paragraphs": [paragraph("模型先做笔记。这类后编辑很慢。", "E1")]})
        report = workflow.write_report(ask, BRIEF, QUESTIONS, cards, lambda *_: [])
        self.assertEqual(report["sections"][0]["paragraphs"], [paragraph("模型先生成阅读笔记，再作答。", "E1")])
