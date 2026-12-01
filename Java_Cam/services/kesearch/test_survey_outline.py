import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from survey_map import Sources, _local, build_survey_map


def section(sid, title, text="", page=1, **fields):
    blocks = [{"type": "text", "page": page, "block_index": 1, "text": text}] if text else []
    return {"id": sid, "title": title, "blocks": blocks, **fields}


class SurveyOutlineTest(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)

    def test_local_figure_spanning_two_chapters_preserves_the_third_body_branch(self):
        sections = [section("a", "2 Pre-training", "The training corpus contains several million documents."),
                    section("b", "3 Adaptation", "Additional supervision aligns the encoder with specific tasks."),
                    section("c", "4 Evaluation protocols", "Independent evaluations measure accuracy across domains.")]
        caption = "Fig. 2. Taxonomy of parameter updates across training stages."
        sections[0]["blocks"].append({"type": "figure", "kind": "image", "page": 1,
                                      "block_index": 2, "caption": caption})
        (self.folder / "reader.json").write_text(json.dumps({"sections": sections, "pages": 2}))
        ev = {"kind": "figure", "sectionId": "a", "page": 1, "blockIndex": 2, "text": caption}
        root = {"id": "diagram-1", "parentId": None, "label": "Initial weights (§2)", "relation": "分类",
                "origin": "author", "evidence": [ev], "papers": []}
        leaf = {**root, "id": "diagram-2", "parentId": root["id"], "label": "Adapted weights (§3)"}
        with patch("survey_map.read_figure_tree", return_value=[root, leaf]):
            result = build_survey_map(self.folder)
        self.assertEqual(result["structure"], "synthesized")
        nodes = {n["label"]: n for n in result["nodes"]}
        self.assertEqual(nodes[leaf["label"]]["parentId"], root["id"])
        self.assertEqual(nodes["Evaluation protocols"]["evidence"][0]["sectionId"], "c")

    def test_sections_with_plain_prose_support_a_branch_through_an_empty_chapter(self):
        paragraph = "Two independent encoders project queries and documents into a shared space."
        sections = [section("document", "Search systems", level=0),
                    section("search", "2 Search architectures", parent_id="document"),
                    section("overview", "2.1 Overview", parent_id="search"),
                    section("dense", "2.1.1 Dual encoders", paragraph, 3, parent_id="overview"),
                    section("ranking", "2.2 Late interaction", "Term-level scores are summed during ranking.", 4),
                    section("empty", "3 Unsupported algorithms"),
                    section("index", "Index Terms", "Index Terms: Natural Language Processing."),
                    section("meta", "Author biographies", "Imaginary Methods (IM) appear only in a biography.")]
        reader = {"title": "Search systems", "pages": 4, "sections": sections}
        (self.folder / "reader.json").write_text(json.dumps(reader))
        result = build_survey_map(self.folder)
        self.assertEqual(result["structure"], "synthesized")
        nodes = {n["label"]: n for n in result["nodes"]}
        self.assertEqual(set(nodes), {"Search architectures", "Dual encoders", "Late interaction"})
        root = nodes["Search architectures"]
        self.assertEqual([nodes[k]["parentId"] for k in ("Dual encoders", "Late interaction")],
                         [root["id"], root["id"]])
        self.assertEqual(root["evidence"], [{"sectionId": "dense", "page": 3, "blockIndex": 1,
                                            "kind": "text", "text": paragraph}])
        self.assertTrue(all(n["origin"] == "inferred" for n in nodes.values()))

    def test_ieee_letters_stay_in_their_chapter_even_with_flat_reader_levels(self):
        titles = ["IV. TRAINING METHODS", "A. Pre-training", "B. Transfer learning",
                  "C. TRADITIONAL FINE-TUNING", "V. CHATGPT AND LLM APPLICATIONS:",
                  "H. Customer support", "I. Robotics", "J. Speech recognition",
                  "VI. MEASUREMENT: TASKS AND METRICS", "A. Translation accuracy"]
        sections = [section(str(i), t, "Researchers report several experiments on this topic.", level=1)
                    for i, t in enumerate(titles)]
        nodes = {n["label"]: n for n in _local(Sources(self.folder, {"sections": sections}), spine_only=True)}
        for child, parent in [("TRADITIONAL FINE-TUNING", "TRAINING METHODS"),
                              ("Robotics", "CHATGPT AND LLM APPLICATIONS"),
                              ("Speech recognition", "CHATGPT AND LLM APPLICATIONS"),
                              ("Translation accuracy", "MEASUREMENT: TASKS AND METRICS")]:
            self.assertEqual(nodes[child]["parentId"], nodes[parent]["id"])

    def test_abbreviations_and_cross_chapter_proximity_cannot_supply_a_parent(self):
        sections = [section("middle", "2 Encoder training", "Scores are computed on held-out queries.", level=1),
                    section("orphan", "3.2 Retrieval quality", "Precision estimates vary across queries.", level=2),
                    section("late", "3.2.1 Scoring rules", "Independent samples estimate the average precision.",
                            parent_id="missing"),
                    section("names", "4 Candidate methods", "Hierarchical Sampling (HS) appears in the literature."),
                    section("noise", "5 Private notes", "Private notes were printed in a page footer.")]
        sections[-1]["blocks"][0]["kind"] = "page_footer"
        nodes = {n["label"]: n for n in _local(Sources(self.folder, {"sections": sections}), spine_only=True)}
        self.assertIsNone(nodes["Retrieval quality"]["parentId"])
        self.assertEqual(nodes["Scoring rules"]["parentId"], nodes["Retrieval quality"]["id"])
        self.assertNotIn("Private notes", nodes)
        self.assertNotIn("Hierarchical Sampling", nodes)

    def test_chinese_and_unnumbered_sections_use_the_authors_order(self):
        sections = [section("intro", "第一章 检索评估"),
                    section("metrics", "第一节 排序指标", "实验以查询相关文档的排名评估系统。", 2),
                    section("chapter", "Vector indexing", "The index stores document vectors in partitions.", level=1),
                    section("part", "Product quantization", "Compression stores each vector as a short code.", level=2),
                    section("sibling", "Graph traversal", "The search explores connected neighbors at query time.", level=2)]
        nodes = {n["label"]: n for n in _local(Sources(self.folder, {"sections": sections}), spine_only=True)}
        self.assertEqual(nodes["排序指标"]["parentId"], nodes["检索评估"]["id"])
        self.assertEqual(nodes["检索评估"]["evidence"][0]["page"], 2)
        for label in ("Product quantization", "Graph traversal"):
            self.assertEqual(nodes[label]["parentId"], nodes["Vector indexing"]["id"])

    def test_unbookmarked_pdf_can_continue_a_list_across_synthetic_page_sections(self):
        def read(last_page):
            sections = [section("start", "第 1 页", "Matching methods fall into two families:", 1),
                        section("second", "第 2 页", "(1) Token matching: documents share literal tokens.", 2),
                        section("end", f"第 {last_page} 页", "(2) Vector matching: documents have similar embeddings.", last_page)]
            (self.folder / "reader.json").write_text(json.dumps({"pages": last_page, "sections": sections}))
            return build_survey_map(self.folder)["nodes"]

        nodes = read(3)
        self.assertEqual({n["label"] for n in nodes}, {"Matching methods", "Token matching", "Vector matching"})
        children = [n for n in nodes if n["parentId"]]
        self.assertEqual([(n["origin"], n["evidence"][-1]["page"]) for n in children],
                         [("author", 2), ("author", 3)])
        self.assertFalse(any(n["origin"] == "author" for n in read(4)))

    def test_small_paper_keeps_all_documented_subsections_within_the_node_budget(self):
        sections = [section("chapter", "1 Evaluation tasks")] + [
            section(str(i), f"1.{i} Dataset {i}", "Each benchmark evaluates a specific set of questions.")
            for i in range(1, 15)]
        nodes = _local(Sources(self.folder, {"sections": sections}), spine_only=True)
        self.assertEqual(len(nodes), len(sections))
        self.assertTrue(all(n["parentId"] == nodes[0]["id"] for n in nodes[1:]))

    def test_printed_contents_repairs_false_top_level_headings_between_verified_boundaries(self):
        toc = "1 Model architectures ..... 2\n1.1 Text encoders ..... 3\n2 Experimental results 4\nBibliography 8"
        sections = [section("document", "Benchmarks", level=0),
                    section("toc", "Contents", toc),
                    section("design", "Model architectures", level=1),
                    section("encoder", "1.1 Text encoders", "The encoder computes a distributed representation.", 3),
                    section("system", "Example system", "One implementation combines both representation types.", 3,
                            level=1, parent_id="document"),
                    section("header", "CHAPTER 1. MODEL ARCHITECTURES 3", "Additional observations follow here.", 3,
                            level=1, parent_id="document"),
                    section("evaluation", "Experimental results", level=1),
                    section("metric", "2.1 Efficiency", "Memory usage determines throughput during evaluation.", 5),
                    section("timing", "Wall-clock time", "The experiments report elapsed time in minutes.", 6,
                            level=1, parent_id="document"),
                    section("ref", "Bibliography", "A list of cited publications.", 8),
                    section("appendix", "Replication experiments", "Further experiments use a different corpus.", 9,
                            level=1, parent_id="document")]
        nodes = {n["label"]: n for n in _local(Sources(self.folder, {"sections": sections}), spine_only=True)}
        self.assertEqual(nodes["Text encoders"]["parentId"], nodes["Model architectures"]["id"])
        self.assertEqual(nodes["Example system"]["parentId"], nodes["Text encoders"]["id"])
        self.assertEqual(nodes["Wall-clock time"]["parentId"], nodes["Efficiency"]["id"])
        self.assertIsNone(nodes["Replication experiments"]["parentId"])
        self.assertFalse(any(label.startswith("CHAPTER") for label in nodes))

        sections[1]["blocks"][0]["text"] = toc.replace("2 Experimental results", "3 Experimental results")
        nodes = {n["label"]: n for n in _local(Sources(self.folder, {"sections": sections}), spine_only=True)}
        self.assertIsNone(nodes["Example system"]["parentId"])
