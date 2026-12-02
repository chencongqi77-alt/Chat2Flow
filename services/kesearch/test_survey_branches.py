from copy import deepcopy
from unittest import TestCase

from survey_branches import literature_branches


def topic(nid, parent=None, refs=()):
    evidence = {"kind": "text", "sectionId": nid, "page": 1, "blockIndex": 0, "text": nid}
    return {"id": nid, "parentId": parent, "label": nid, "evidence": [evidence],
            "papers": [{"referenceId": rid, "evidence": evidence} for rid in refs]}


class LiteratureBranchesTest(TestCase):
    def test_prune_then_fold_keeps_the_original_paper_bridge_and_two_way_splits(self):
        child = topic("Transformer", "Methods", ["attention"])
        child["papers"][0]["findings"] = [{"label": "parallel decoding"}]
        nodes = [child, topic("No studies", "Methods"), topic("Methods", "Components", ["attention"]),
                 topic("Unsupported chapter"), topic("Components"),
                 topic("Vision", refs=["patches"]), topic("NLP", "Vision", ["encoder"]),
                 topic("CV", "Vision", ["image"])]
        original = deepcopy(nodes)
        result = literature_branches(nodes)
        self.assertEqual([(n["id"], n["parentId"]) for n in result],
                         [("Components", None), ("Vision", None), ("NLP", "Vision"), ("CV", "Vision")])
        self.assertEqual(result[0]["papers"], child["papers"])
        self.assertEqual([e["sectionId"] for e in result[0]["evidence"]], ["Components", "Methods", "Transformer"])
        self.assertEqual(literature_branches(result), result)
        self.assertEqual(nodes, original)

    def test_overflow_rolls_papers_up_to_the_grounded_parent(self):
        nodes = [topic("Methods"), topic("Other field", refs=["other"])]
        nodes.extend(topic(f"method-{i}", "Methods", [str(i)]) for i in range(12))
        result = literature_branches(nodes)
        children = [n for n in result if n["parentId"] == "Methods"]
        self.assertEqual([n["id"] for n in children], [f"method-{i}" for i in range(8)])
        papers = {p["referenceId"]: p for n in result for p in n["papers"]}
        self.assertEqual(set(papers), {str(i) for i in range(12)} | {"other"})
        for i in range(12):
            self.assertEqual(papers[str(i)]["evidence"]["sectionId"], f"method-{i}")

    def test_root_budget_favours_distinct_studies_and_keeps_source_order(self):
        nodes = [topic(f"topic-{i}", refs=["shared"] if i < 4 else [str(i)]) for i in range(11)]
        self.assertEqual([n["id"] for n in literature_branches(nodes)],
                         ["topic-0", *(f"topic-{i}" for i in range(4, 11))])

    def test_sparse_input_does_not_invent_siblings_or_papers(self):
        empty = [topic("Models"), topic("Background", "Models")]
        self.assertEqual(literature_branches(empty), [])
        result = literature_branches([*empty, topic("Encoder", "Models", ["paper"])])
        self.assertEqual([(n["id"], len(n["papers"])) for n in result], [("Models", 1)])
        result = literature_branches([*empty, topic("Encoder", "Models", ["a"]), topic("Decoder", "Models", ["b"])])
        self.assertEqual([(n["id"], n["parentId"]) for n in result], [("Encoder", None), ("Decoder", None)])

    def test_note_repeating_its_own_heading_preserves_distinct_children_and_citations(self):
        nodes = [topic("Clustering", refs=["survey"]), topic("clustering", "Clustering", ["study"]),
                 topic("Density", "clustering", ["d"]), topic("Centroids", "Clustering", ["c"]),
                 topic("density", "Clustering", ["d2"])]
        result = literature_branches(nodes)
        self.assertEqual([n["id"] for n in result], ["Clustering", "Density", "Centroids"])
        self.assertEqual([n["parentId"] for n in result], [None, "Clustering", "Clustering"])
        self.assertEqual([[p["referenceId"] for p in n["papers"]] for n in result],
                         [["survey", "study"], ["d", "d2"], ["c"]])
