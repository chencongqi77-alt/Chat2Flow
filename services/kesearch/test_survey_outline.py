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

    def test_organization_chart_recovers_numbered_run_in_headings_and_keeps_undrawn_sections(self):
        caption = "Fig. 1. An overview of the paper organization."
        sections = [section("background", "2 Background"),
                    section("models", "2.1 Language models", "A language model estimates conditional token probabilities."),
                    section("search", "2.2 Tree search", "Search can compare several alternative paths."),
                    section("agent", "3 Agent optimization", "Agents can be trained from collected trajectories."),
                    section("tune", "3.1 Agent training", "3.1.1 Data collection. Training uses examples collected from agents."),
                    section("evaluation", "4 Evaluation", "Experiments measure the quality of generated trajectories."),
                    section("bench", "4.1 Benchmarks", "The benchmarks cover several distinct task domains.")]
        sections[4]["blocks"].append({"type": "text", "page": 2, "block_index": 14,
                                      "text": "3.1.2 Parameter tuning. Parameters are updated using training examples."})
        sections[0]["blocks"].append({"type": "figure", "kind": "image", "page": 1, "block_index": 12,
                                      "caption": caption})
        reader = {"title": "Optimization methods", "sections": sections, "pages": 2}
        (self.folder / "reader.json").write_text(json.dumps(reader))
        (self.folder / "source.pdf").touch()
        # The PDF paints the cells by column and joins adjacent text objects.
        # An earlier mention on this same page is outside the run before the caption.
        text = ("4.1 Benchmarks were suggested by an earlier survey.\nAgents\n2. Background3. Agent optimization"
                "4. Evaluation3.1 Agent training3.1.1 Data collection3.1.2 Parameter tuning\n" + caption)
        with patch("survey_figure._page_text", return_value=text):
            result = build_survey_map(self.folder)
        self.assertEqual(result["structure"], "synthesized")
        nodes = {n["label"]: n for n in result["nodes"]}
        for child, parent in (("Language models", "Background"), ("Tree search", "Background"),
                              ("Agent training", "Agent optimization"), ("Data collection", "Agent training"),
                              ("Parameter tuning", "Agent training"), ("Benchmarks", "Evaluation")):
            self.assertEqual(nodes[child]["parentId"], nodes[parent]["id"])
        self.assertEqual([(e["kind"], e["page"], e["blockIndex"]) for e in nodes["Parameter tuning"]["evidence"]],
                         [("text", 2, 14), ("figure", 1, 12)])
        self.assertEqual([e["kind"] for e in nodes["Benchmarks"]["evidence"]], ["text"])

    def test_chapter_evidence_prefers_its_explanation_of_the_subdivisions(self):
        chapter = section("t", "3 Agent Training", "Agent training builds on general model training.")
        explanation = "We classify these approaches into supervised learning, reward optimization and hybrid learning."
        chapter["blocks"].append({"type": "text", "page": 2, "block_index": 2, "text": explanation})
        sections = [chapter, section("a", "3.1 Supervised Learning"), section("b", "3.2 Reward Optimization"),
                    section("c", "3.3 Hybrid Learning")]
        nodes = _local(Sources(self.folder, {"sections": sections}), spine_only=True)
        self.assertEqual(nodes[0]["evidence"][0]["text"], explanation)

    def test_chapter_excerpt_includes_late_classification_of_inline_headings(self):
        grouping = "We categorize these approaches into reward shaping and preference alignment."
        first = "Optimizing agent behavior requires repeated interactions. " * 12 + grouping
        chapter = section("rl", "3.2 Reinforcement Learning Methods", first)
        for index, label in enumerate(("Reward shaping", "Preference alignment"), start=1):
            chapter["blocks"].append({"type": "text", "page": 2, "block_index": index + 1,
                                      "text": f"3.2.{index} {label}. Reinforcement learning methods use these techniques."})
        corpus = Sources(self.folder, {"sections": [chapter]})
        corpus.organization = {("rl", f"s{i}"): {"text": f"3.2.{i} {label}", "kind": "figure"}
                               for i, label in enumerate(("Reward shaping", "Preference alignment"), start=1)}
        node = _local(corpus, spine_only=True)[0]
        self.assertIn(grouping, node["evidence"][0]["text"])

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


class LocalDiagramScopeTest(TestCase):
    def test_section_pointers_and_matching_headings_anchor_floating_diagram_subtrees(self):
        from survey_map import _graft_local_figure
        with TemporaryDirectory() as directory:
            folder = Path(directory)
            raw = [section("m", "2 Methods", "The two approaches use separate data representations."),
                   section("a", "2.1 Alpha methods", "Alpha methods encode sparse structures."),
                   section("b", "2.2 Beta methods", "Beta methods index full text passages."),
                   section("e", "3 Evaluation", "Quality was assessed on benchmark problems.")]
            corpus = Sources(folder, {"sections": raw})
            ev = {"sectionId": "a", "blockIndex": 5, "page": 1, "kind": "figure", "text": "Figure 1."}
            figure = [dict(id=k, parentId=p, label=label, origin="author", relation="作者图示分类",
                           evidence=[ev], papers=[]) for k, p, label in
                      [("fa", None, "Alpha methods (§2.1)"), ("fb", None, "Beta methods"),
                       ("fd", "fb", "A printed subtopic")]]
            outline, placed = _graft_local_figure(figure, _local(corpus, spine_only=True), corpus)
        nodes = {n["id"]: n for n in outline}
        self.assertEqual([n["label"] for n in outline if n["parentId"] is None], ["Methods", "Evaluation"])
        self.assertEqual([nodes[n["parentId"]]["label"] for n in placed], ["Methods", "Methods", "Beta methods"])

    def test_figure_typo_requires_the_same_parent_and_printed_body_definition(self):
        from survey_map import _merge_printed_typos
        first, correct = "Betch-Generated Dynamic Profiles", "Batch-Generated Dynamic Profiles"
        body = {"sectionId": "profiles", "blockIndex": 5, "page": 3, "kind": "text",
                "text": correct + ". These profiles are generated in bulk."}
        fig = {**body, "kind": "figure", "blockIndex": 9, "text": first}
        typo = dict(id="fig", parentId="profiles", origin="author", relation="分类", label=first,
                    evidence=[fig, body], papers=[{"referenceId": "r1", "origin": "figure"}])
        def candidate(parent, ev):
            return dict(id="body", parentId=parent, origin="inferred", relation="概念", label=correct,
                        evidence=[ev], papers=[])
        for parent, ev in [("another", body), ("profiles", {**body, "blockIndex": 7}),
                           ("profiles", {**body, "text": "There are multiple types of dynamic profiles."})]:
            nodes = _merge_printed_typos({"nodes": [typo, candidate(parent, ev)]})["nodes"]
            self.assertEqual(len(nodes), 2)
        nodes = _merge_printed_typos({"nodes": [typo, candidate("profiles", body)]})["nodes"]
        self.assertEqual([n["label"] for n in nodes], [correct])
        self.assertIn(fig, nodes[0]["evidence"])
        self.assertEqual(nodes[0]["papers"], typo["papers"])
