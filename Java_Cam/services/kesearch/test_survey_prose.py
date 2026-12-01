"""Text-only readers with no usable outline, diagram, or model."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from survey_map import build_survey_map


class SurveyProseTest(unittest.TestCase):
    def survey(self, *paragraphs):
        blocks = [{"type":"text", "page":i+1, "block_index":i, "text":text} for i, text in enumerate(paragraphs)]
        reader = {"title":"Survey", "pages":len(blocks),
                  "sections":[{"id":"body", "title":"", "level":0, "blocks":blocks}]}
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "reader.json").write_text(json.dumps(reader))
            result = build_survey_map(folder)
        self.assertEqual(result["structure"], "synthesized")
        self.assertEqual(result["figures"], [])
        return result["nodes"]

    def family(self, nodes, label):
        parent = next(n for n in nodes if n["label"] == label)
        return [n for n in nodes if n["parentId"] == parent["id"]]

    def test_single_paragraph_passive_and_compound_numbered_names(self):
        text = ("Quality measures can be grouped into three broad classes, namely "
                "(i) precision and recall; (ii) latency; and (iii) throughput. "
                "The authors also compare training cost across systems.")
        nodes = self.survey(text)
        children = self.family(nodes, "Quality measures")
        self.assertEqual([n["label"] for n in children], ["precision and recall", "latency", "throughput"])
        self.assertEqual({n["origin"] for n in children}, {"author"})
        for n in children:
            self.assertEqual(n["evidence"][0]["page"], 1)
            self.assertIn(n["evidence"][0]["text"], text)
        self.assertEqual(len(nodes), 4)

    def test_classification_without_colon_or_count(self):
        self.assertEqual([n["label"] for n in self.family(self.survey(
            "Retrieval architectures are classified into single encoders and dual encoders."),
            "Retrieval architectures")], ["single encoders", "dual encoders"])
        self.assertEqual([n["label"] for n in self.family(self.survey(
            "The two main types of decoding are greedy search and beam search."), "decoding")],
            ["greedy search", "beam search"])
        self.assertEqual([n["label"] for n in self.family(self.survey(
            "Decoding strategies fall into two groups (i) greedy search and (ii) beam search."), "Decoding strategies")],
            ["greedy search", "beam search"])

    def test_counted_list_without_named_parent_remains_inferred(self):
        nodes = self.survey("Three categories: token matching, vector matching and hybrid matching.")
        self.assertEqual([n["label"] for n in nodes], ["token matching", "vector matching", "hybrid matching"])
        self.assertTrue(all(n["parentId"] is None and n["origin"] == "inferred" for n in nodes))

    def test_chinese_active_and_passive_lists(self):
        cases = [
            ("本文将检索技术划分为以下三类：（1）稀疏检索；（2）稠密检索；（3）混合检索。", "检索技术",
             ["稀疏检索", "稠密检索", "混合检索"]),
            ("训练流程通常可分为两个阶段，即表示学习和任务适配。", "训练流程", ["表示学习", "任务适配"]),
        ]
        for text, subject, labels in cases:
            with self.subTest(subject=subject):
                children = self.family(self.survey(text), subject)
                self.assertEqual([n["label"] for n in children], labels)
                self.assertTrue(all(n["origin"] == "author" for n in children))
                if subject == "训练流程":
                    self.assertTrue(all(n["relation"] == "阶段" for n in children))

    def test_numbered_definitions_keep_introduction_and_item_page(self):
        nodes = self.survey("Matching methods fall into two families:",
                            "(1) Token matching: documents share literal tokens.",
                            "(2) Vector matching: documents have similar embeddings.")
        children = self.family(nodes, "Matching methods")
        self.assertEqual([n["label"] for n in children], ["Token matching", "Vector matching"])
        self.assertEqual([{e["page"] for e in n["evidence"]} for n in children], [{1,2}, {1,3}])

    def test_incomplete_lists_and_adjacent_prose_do_not_form_branches(self):
        for paragraphs in [
            ["We compare precision, recall and latency."],
            ["Retrieval approaches fall into three families: sparse models and dense models."],
            ["Retrieval methods are grouped into lexical models and approaches which require labels."],
            ["The original image is split into some patches and encoded using discrete tokens."],
            ["Existing practices typically fall into two categories: exact duplicates and near-duplicates."],
            ["In general, these strategies can be divided into two categories: heuristic-based and judgment-based."],
            ["We classify retrieval into two types:", "(1) Dense matching.", "(3) Better metrics."],
            ["We classify retrieval into two types:", "The next paragraph reviews the literature.",
             "Dense matching refers to a learned search function."],
            ["如果将检索方法分为稀疏检索和稠密检索，会忽略混合检索。"],
        ]:
            with self.subTest(paragraphs=paragraphs):
                self.assertFalse(any(n["origin"] == "author" for n in self.survey(*paragraphs)))
