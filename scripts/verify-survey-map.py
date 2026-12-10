#!/usr/bin/env python3
"""Verify Chat2Flow survey maps against printed classification figures, sections and bibliographies.

Run python scripts/verify-survey-map.py with the Chat2Flow Python service dependencies installed.
Select a parsed paper with --paper 2302.09419.
"""
import argparse
from collections import defaultdict
import json
import os
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = Path(os.environ.get("JAVACAM_RUNTIME_DIR", ROOT / "data/runtime/dev"))
FIGURE_PAPER = "2311.05232"
MITIGATION_PAPER = "2401.01313"
FOUNDATION_PAPER = "2302.09419"
PLANNING_PAPER = "2502.11221"
AGENT_PAPER = "2503.21460"
CODE_PAPER = "2504.20799"
OPTIMIZATION_PAPER = "2503.12434"
OPTIONAL_PAPERS = (FOUNDATION_PAPER, PLANNING_PAPER, AGENT_PAPER, CODE_PAPER, OPTIMIZATION_PAPER)
# Direct parent/child relationships checked against the printed surveys.
BODY_EDGES = {
    "2402.06853": {
        "History and Development of Large Language Models": ["History of LLMs", "Factors Propelling Large Language Models"],
        "History of LLMs": ["Statistical Language Models"],
        "Factors Propelling Large Language Models": ["Data Diversity"],
        "Applications of Large Language Models": ["Drug Discovery"],
    },
    "2503.17403": {
        "ChatGPT: Architecture and Functionality": ["Transformer-based Models", "Encoder-Decoder Models", "Multimodal Models"],
        "ChatGPT and LLM Applications": ["Healthcare", "Code Generation and Completion", "Robotics and Home Automation"],
        "Various Dataset of LLM": ["Datasets for Pre-Training", "Datasets for Fine-Tuning"],
        "Challenges and Ethical Considerations": ["Bias and Fairness", "Privacy Concerns"],
    },
    "doi:10.1109/access.2025.3573955": {
        "Techniques for Enhancing LLMs": ["Pre-trained Models", "Transfer Learning", "Traditional Fine-Tuning"],
        "Advanced Fine-Tuning Techniques": ["PEFT", "LoRA"],
    },
    FIGURE_PAPER: {
        "Hallucination Causes": ["Hallucination from Data", "Hallucination from Training", "Hallucination from Inference"],
        "Hallucination Detection and Benchmarks": ["Hallucination Detection", "Hallucination Benchmarks"],
        "Hallucination Mitigation": ["Mitigating Data-related Hallucinations", "Mitigating Training-related Hallucination",
                                   "Mitigating Inference-related Hallucination"],
    },
}
PAPERS = (*BODY_EDGES, MITIGATION_PAPER)

# Figure 1, physical page 2. Each printed method is paired with a distinctive
# title fragment from its bibliography, independently of the reader's reference IDs.
MITIGATION_METHODS = {
    "Before Generation": [
        ("LLM-Augmenter", "Check your facts and try again"), ("FreshPrompt", "FreshLLMs: Refreshing"),
    ],
    "During Generation": [
        ("Knowledge Retrieval", "A stitch in time saves nine"),
        ("Decompose-and Query framework (D&Q)", "A step closer to comprehensive answers"),
        ("EVER", "EVER: Mitigating hallucination"),
    ],
    "After Generation": [
        ("RARR", "RARR: Researching and revising"),
        ("High Entropy Word Spotting and Replacement", "The troubling emergence of hallucination"),
    ],
    "End-to-End": [("Retrieval-Augmented Generation (RAG)", "Retrieval-augmented generation for knowledge-intensive")],
    "Self Refinement through Feedback and Reasoning": [
        ("Prompting GPT-3 To Be Reliable", "Prompting GPT-3 to be reliable"),
        ("ChatProtect", "Self-contradictory hallucinations"),
        ("Self-Reflection Methodology", "Towards mitigating hallucination in large language models via self"),
        ("Structured Comparative reasoning", "On what basis? Predicting text preference"),
        ("Mind’s Mirror", "Mind’s mirror: Distilling self-evaluation"),
        ("DRESS", "DRESS: Instructing large vision-language models"),
        ("MixAlign", "The knowledge alignment problem"),
        ("CoVe", "Chain-of-verification reduces hallucination"),
        ("CoNLI", "Chain of natural language inference"),
    ],
    "Prompt Tuning": [("UPRISE", "Universal prompt retrieval"), ("SynTra", "Teaching language models to hallucinate less")],
    "Introducing New Decoding Strategy": [
        ("CAD", "Trusting your evidence"), ("DoLa", "Decoding by contrasting layers"),
        ("Inference-Time Intervention (ITI)", "Eliciting truthful answers"),
    ],
    "Utilization of Knowledge Graph": [("RHO", "Reducing hallucination in open-domain dialogues"),
                                      ("FLEEK", "Factual error detection and correction")],
    "Introducing Faithfulness based Loss Function": [
        ("THAM Framework", "Information-theoretic text hallucination reduction"),
        ("Loss Weighting Method", "Detecting and mitigating hallucinations in multilingual summarisation"),
    ],
    "Supervised Finetuning": [
        ("Knowledge Injection and Teacher-Student Approach", "Estimation and reduction of hallucinations"),
        ("HAR", "Hallucination augmented recitations"),
        ("Fine-tuning Language Models for Factuality", "Finetuning language models for factuality"),
        ("BEINFO", "Improving factuality of information-seeking dialogue"),
        ("R-Tuning", "Teaching large language models to refuse unknown questions"),
        ("TWEAK", "Think while you write"),
    ],
}


def check(condition, message):
    if not condition:
        raise ValueError(message)


def key(label):
    return re.sub(r"[^\w]", "", label.casefold())


def locate(workspace, required_papers):
    jobs = {}
    supported = (*required_papers, *OPTIONAL_PAPERS)
    required = ("reader.json", "source.pdf", "reading/survey.json", "cloud/result.zip")
    for manifest in sorted(workspace.glob("*/job.json")):
        job = json.loads(manifest.read_text())
        paper = job.get("paper_id")
        if paper in supported and all((manifest.parent / path).is_file() for path in required):
            jobs[paper] = manifest.parent
    missing = [paper for paper in required_papers if paper not in jobs]
    if missing:
        raise SystemExit(f"缺少本地解析样本 {', '.join(missing)}。请先在阅读器完成这些论文的解析，"
                         f"或用 --workspace 指定含完整解析产物的目录。当前目录为 {workspace}")
    return jobs


def verify_mitigation_figure(result, refs):
    check(result.get("rootLabel") == "Hallucination Mitigation Techniques in LLMs", "Figure 1 root title changed")
    figure = next((ev for ev in result["figures"] if ev["page"] == 2 and re.match(r"Figure\s+1\b", ev["text"], re.I)), None)
    check(figure, "missing Figure 1 on physical page 2")
    children = defaultdict(list)
    labels = {n["id"]: re.sub(r"\s*\(§[\d.]+\)$", "", n["label"]) for n in result["nodes"]}
    nodes = {}
    for node in result["nodes"]:
        label = labels[node["id"]]
        nodes[label] = node
        children[labels.get(node["parentId"])].append(label)
    hierarchy = {
        None: ["Prompt Engineering", "Developing Models"],
        "Prompt Engineering": ["Retrieval Augmented Generation", "Self Refinement through Feedback and Reasoning", "Prompt Tuning"],
        "Retrieval Augmented Generation": ["Before Generation", "During Generation", "After Generation", "End-to-End"],
        "Developing Models": ["Introducing New Decoding Strategy", "Utilization of Knowledge Graph",
                              "Introducing Faithfulness based Loss Function", "Supervised Finetuning"],
    }
    check(dict(children) == hierarchy, f"Figure 1 hierarchy changed: {dict(children)}")
    for label, expected in MITIGATION_METHODS.items():
        papers = [p for p in nodes[label]["papers"] if p["origin"] == "figure"]
        check(len(papers) == len(expected), f"{label}: expected {len(expected)} printed methods, got {len(papers)}")
        for paper, (method, title) in zip(papers, expected):
            ev = paper["evidence"]
            check(paper.get("methodLabel") == method, f"{label}: missing or reordered printed method {method}")
            check(all(ev.get(k) == figure[k] for k in ("kind", "page", "blockIndex", "sectionId")) and key(method) in key(ev["text"]),
                  f"{method}: missing original label or Figure 1 location")
            check(key(title) in key(refs[paper["referenceId"]]["title"]), f"{method}: wrong bibliography entry")


def verify_foundation_tree(nodes, reader):
    children = defaultdict(list)
    for node in nodes:
        children[node["parentId"]].append(node)
    check(2 <= len(children[None]) <= 8, f"unexpected number of top-level topics: {len(children[None])}")
    for node in nodes:
        count = len(children[node["id"]])
        check(count == 0 or 2 <= count <= 8, f"{node['label']} has {count} child topics")
        check(count or node["papers"], f"{node['label']} ends without a paper")

    # A related work elsewhere in this 99-page paper cannot establish attribution here.
    by_section = {s["id"]: s["title"] for s in reader["sections"]}
    by_id = {node["id"]: node for node in nodes}
    references = defaultdict(set)
    for node in nodes:
        for paper in node["papers"]:
            title = by_section[paper["evidence"]["sectionId"]]
            branch = node
            while branch:
                references[title, key(branch["label"])].add(paper["number"])
                branch = by_id.get(branch["parentId"])
    for title, branch, numbers in (
        ("2.1 Transformer for PFMs", "Transformer for PFMs", {38}),
        ("2.3.1 Pretraining Tasks for NLP", "Mask Language Modeling (MLM)", {13, 44}),
        ("2.3.1 Pretraining Tasks for NLP", "Denoising AutoEncoder (DAE)", {45}),
        ("2.3.1 Pretraining Tasks for NLP", "Replaced Token Detection (RTD)", {46}),
        ("2.3.2 Pretraining Tasks for CV", "Pretraining Tasks for CV", {48, 49}),
        ("4.6 Learning by Sharing", "Learning by Sharing", {163, 165, 166}),
    ):
        missing = numbers - references[title, key(branch)]
        check(not missing, f"{branch} lacks its cited works {sorted(missing)} from {title}")


def verify_planning_figure(result, refs, reader):
    # Follow the edges in Figure 1, physical page 2. Two branches independently use "Fine-tuning".
    hierarchy = {
        None: ["Foundation", "Performance Criteria", "Evaluation"],
        "Foundation": ["Task Decomposition", "LLM+Classical Planner", "Search Algorithm", "Fine-tuning"],
        "Performance Criteria": ["Completeness", "Executability", "Optimality", "Representation", "Generalization", "Efficiency"],
        "Completeness": ["Plan Correctness", "Plan Achievability"],
        "Executability": ["Object Grounding", "Action Grounding", "Sample-then-Filter", "Closed-Loop Systems"],
        "Optimality": ["LLM + Optimizer", "A* Search-Based Methods"],
        "Representation": ["LLM-as-a-Translator", "LLM-as-a-Planner"],
        "Generalization": ["Fine-tuning", "Generalized Planning", "Skill Storage"],
        "Efficiency": ["Reduced LLM and World Model Calls", "Shorter Inputs and Outputs", "Smaller Model Size"],
        "Evaluation": ["Datasets", "Methods", "Metrics"],
        "Datasets": ["Planning-Focused", "Downstream Tasks"],
        "Methods": ["Verifier; Groundtruth", "Human Evaluation", "LLM-as-a-Judge"],
    }
    figure = next((f for f in result["figures"] if f["page"] == 2 and "Taxonomy of LLM Planning" in f["text"]), None)
    check(figure and key(result.get("rootLabel", "")) == key("LLM Planning"), "missing printed Figure 1")
    nodes = result["nodes"]
    labels = {n["id"]: key(re.sub(r"\(\s*§[^)]*\)", "", n["label"])) for n in nodes}
    children = defaultdict(list)
    for n in nodes:
        children[labels.get(n["parentId"])].append(labels[n["id"]])
    expected = {key(parent) if parent else None: list(map(key, names)) for parent, names in hierarchy.items()}
    check(dict(children) == expected, f"Figure 1 branches or reading order changed: {dict(children)}")
    samples = {"Task Decomposition": ["ProgPrompt", "AdaPlanner"],
               "A* Search-Based Methods": ["ToolChain", "SayCanPay"],
               "LLM-as-a-Judge": ["BioPlanner"]}
    for label, titles in samples.items():
        node = next(n for n in nodes if labels[n["id"]] == key(label))
        rows = [p for p in node["papers"] if p["origin"] == "figure" and p["evidence"]["blockIndex"] == figure["blockIndex"]]
        for title in titles:
            check(any(key(title) in key(refs[p["referenceId"]]["title"]) for p in rows), f"missing {title} at {label}")
    for n in nodes:
        if labels[n["id"]] not in expected:
            check(any(p["origin"] == "figure" for p in n["papers"]), f"missing printed studies at {n['label']}")
    sections = {s["id"]: s["title"] for s in reader["sections"]}
    for node in nodes:
        parent = labels.get(node["parentId"])
        chapter = {(key("Foundation"), key("Fine-tuning")): 2,
                   (key("Generalization"), key("Fine-tuning")): 7,
                   (key("Optimality"), key("A* Search-Based Methods")): 5}.get((parent, labels[node["id"]]))
        if chapter:
            check(any(ev["kind"] == "text" and sections[ev["sectionId"]].startswith(f"{chapter} ")
                      for ev in node["evidence"]), f"{node['label']} needs corroboration in Chapter {chapter}")


def verify_optimization_outline(result, reader):
    # Figure 1 (p. 3) prints these chapter/section numbers, including run-in
    # headings that the reader represents as paragraphs rather than TOC entries.
    sections = {m[1]: (s["id"], m[2]) for s in reader["sections"]
                if (m := re.match(r"^(\d+(?:\.\d+)*)\s+(.+)", s["title"]))}
    titles = {number: heading for number, (_, heading) in sections.items()}
    titles.update({
        "3.1.1": "Trajectory Data Construction for Agent Fine-Tuning",
        "3.1.2": "Trajectory-based Fine-Tuning for Agent",
        "3.2.1": "Reward Function-based Optimization",
        "3.2.2": "Preference Alignment-based Optimization",
        "4.2.1": "Feedback-based Self-Reflection Optimization",
        "4.2.2": "External Feedback-based Optimization",
        "4.2.3": "Meta-Prompt Optimization",
    })
    figure = next((e for e in result["figures"] if e["page"] == 3 and "Paper Organization" in e["text"]), None)
    check(figure, "missing the paper organization diagram on p. 3")
    nodes = result["nodes"]
    edges = {(n["parentId"], key(n["label"])): n for n in nodes}
    found = {}
    for number in ("2", "2.1", "2.2", "3", "3.1", "3.2", "3.3", "3.1.1", "3.1.2", "3.2.1", "3.2.2",
                   "4", "4.1", "4.2", "4.3", "4.4", "4.5", "4.2.1", "4.2.2", "4.2.3", "5", "6", "6.3",
                   "7", "7.1", "7.2", "7.3", "7.4", "8"):
        parent = found[number.rsplit(".", 1)[0]]["id"] if "." in number else None
        node = edges.get((parent, key(titles[number])))
        check(node, f"missing printed section {number} {titles[number]} under its original parent")
        if number not in {"2.1", "2.2", "6.3", "7.1", "7.2", "7.3", "7.4"}:
            check(any(ev["kind"] == "figure" and ev["page"] == figure["page"]
                      and ev["blockIndex"] == figure["blockIndex"] and ev["text"].startswith(number + " ")
                      for ev in node["evidence"]), f"missing Figure 1 location on §{number}")
        found[number] = node
    # Follow assignments back to each printed section, including studies attached
    # to finer categories. A citation from a different chapter is insufficient.
    parents = {n["id"]: n["parentId"] for n in nodes}
    cited = defaultdict(set)
    table_rows = {"Experience-based": "4.1", "Feedback-based": "4.2", "Tool-based": "4.3",
                  "Retrieval-based": "4.4", "Multi-Agent collaboration": "4.5"}
    for node in nodes:
        for row in node["papers"]:
            branch = node["id"]
            evidence = row["evidence"]
            source = evidence["sectionId"]
            # Table 7 precedes all five subsections. Its row label establishes
            # the branch even when a paper has no second link to the body text.
            if evidence["kind"] == "table" and source == sections["4"][0] and evidence["page"] == 14:
                cells = evidence["text"].split(" · ")
                if cells[0].startswith("Table 7.") and len(cells) >= 3 and cells[1] in table_rows:
                    source = sections[table_rows[cells[1]]][0]
            while branch:
                cited[branch, source].add(row["number"])
                branch = parents[branch]
    for number, examples in (("3.1", {13, 169}), ("3.2", {84}), ("3.3", {18}), ("4.1", {82}),
                             ("4.2", {58, 136}), ("4.3", {130, 167}), ("4.4", {6, 64}), ("4.5", {53, 121})):
        check(cited[found[number]["id"], sections[number][0]] & examples,
              f"missing representative studies from §{number} {sorted(examples)}")
    check(cited[found["5"]["id"], sections["5.2"][0]] & {42, 166}, "missing frameworks presented in §5.2")
    check(cited[found["6.3"]["id"], sections["6.3"][0]] & {197, 140}, "missing datasets in Table 11")
    check(cited[found["7.3"]["id"], sections["7.3"][0]] & {9, 103, 153, 201},
          "missing the embodied agents cited on p. 23: RoCo, Cooperative Embodied Agents, SayCan or Voyager")
    check(cited[found["3.1"]["id"], sections["3.2"][0]].isdisjoint({84, 169}),
          "environment-based rewards from §3.2 were mistaken for trajectory filtering in §3.1")
    check(all(n["id"] in parents.values() or n["papers"] for n in nodes), "empty terminal topic")


def verify(folder, paper, figure, checkpoint=None, published=False):
    from deal_survey.reader import reference_catalogue
    from survey_map import Sources, build_survey_map
    from survey_expansion import expand_survey_map

    reader = json.loads((folder / "reader.json").read_text())
    if published:
        base = json.loads((folder / "survey-map.json").read_text())["map"]
        result = json.loads((folder / "survey-map-expanded.json").read_text())["map"]
        check(not result["expansion"]["reviewFailed"], "last literature review failed")
    else:
        base = checkpoint if checkpoint is not None else build_survey_map(folder)
        result = expand_survey_map(folder, base)
    check(result["structure"] == ("author-figure" if figure else "synthesized"), f"unexpected structure {result['structure']}")
    nodes = result["nodes"]
    by_id = {node["id"]: node for node in nodes}
    check(len(by_id) == len(nodes), "duplicate node ID")

    body = defaultdict(list)
    mentions = defaultdict(list)
    for section in reader["sections"]:
        for b in section["blocks"]:
            kind = b["type"]
            if kind == "figure" and b.get("kind") == "table":
                kind = "table"
            location = section["id"], b.get("block_index"), b.get("page"), kind
            body[location].append(" ".join((b.get("caption") or b.get("text") or "").split()))
        for ref in section.get("references", []):
            for q in ref.get("quotes", []):
                mentions[section["id"], q["block_index"], q["page"], ref["id"]].append(" ".join(q["text"].split()))
    refs = reference_catalogue(reader)
    corpus = Sources(folder, reader)
    sibling_labels = set()
    assignments = evidence_count = 0
    for node in nodes:
        parent = node["parentId"]
        label = node["label"]
        pair = parent, key(label)
        check(pair not in sibling_labels, f"duplicate sibling {label}")
        sibling_labels.add(pair)
        visited = {node["id"]}
        while parent is not None:
            check(parent in by_id and parent not in visited, f"orphan or cycle at {label}")
            visited.add(parent)
            parent = by_id[parent]["parentId"]
        check(node["evidence"], f"no evidence for {label}")
        cited = set()
        entries = [(ev, None) for ev in node["evidence"]]
        for row in node["papers"]:
            rid = row["referenceId"]
            check(rid in refs and rid not in cited, f"unknown or duplicate reference {rid} in {label}")
            cited.add(rid)
            entries.append((row["evidence"], rid))
        assignments += len(cited)
        evidence_count += len(entries)
        for ev, rid in entries:
            loc = ev["sectionId"], ev["blockIndex"], ev["page"], ev["kind"]
            quote = " ".join(ev["text"].split())
            check(quote and loc in body and 1 <= ev["page"] <= reader["pages"], f"missing source block at {label} {loc}")
            if ev["kind"] == "text":
                check(any(quote in passage for passage in body[loc]), f"text mismatch at {label} {loc}")
                if rid:
                    check(corpus.has_marker(rid, quote), f"missing printed citation for {rid} at {label} {loc}")
                    matches = mentions[ev["sectionId"], ev["blockIndex"], ev["page"], rid]
                    check(any(q and (q in quote or quote in q) for q in matches),
                          f"reference {rid} has no matching citation at {label} {loc}")

    if paper == FOUNDATION_PAPER:
        verify_foundation_tree(nodes, reader)
        anchors = "主题分支数、末级论文覆盖及原文 2.1、2.3.1、2.3.2 节的引文"
    elif paper == PLANNING_PAPER:
        verify_planning_figure(result, refs, reader)
        anchors = "Figure 1 全部分类连线及三个末级主题的书目抽查"
    elif paper == OPTIMIZATION_PAPER:
        verify_optimization_outline(result, reader)
        anchors = "图 1 与第 2–4 章层级、八个方法分支引文、框架与数据集，以及四个应用领域与具身智能引文"
    elif paper in (AGENT_PAPER, CODE_PAPER):
        expected_roots = (["Agent Methodology", "Evaluation and Tools", "Real-World Issues", "Applications", "Challenges and Future Trends"]
                          if paper == AGENT_PAPER else ["Taxonomy of Hallucination by CodeLLMs",
                          "Benchmarks and Metrics to Evaluate Hallucinations by CodeLLMs",
                          "Causes of Hallucinations in Code Generation", "Hallucination Mitigation Methods"])
        roots = {key(n["label"]) for n in nodes if n["parentId"] is None}
        check(all(key(label) in roots for label in expected_roots), "missing a survey-wide section")
        if paper == AGENT_PAPER:
            chapter_topics = {"Profile Definition", "Memory Mechanism", "Planning Capability", "Action Execution",
                              "Agent Collaboration", "Agent Evolution"}
            check(roots.isdisjoint(map(key, chapter_topics)), "a chapter-only figure was promoted to the survey root")
            parent = None
            for label in ("Agent Methodology", "Agent Construction", "Profile Definition"):
                node = next((n for n in nodes if n["parentId"] == parent and key(n["label"]) == key(label)), None)
                check(node, f"chapter figure lost the {label} branch")
                parent = node["id"]
            profiles = {key(n["label"]): n for n in nodes if n["parentId"] == parent}
            check(key("Betch-Generated Dynamic Profiles") not in profiles or key("Batch-Generated Dynamic Profiles") not in profiles,
                  "duplicated dynamic profiles from the figure and body")
            for label, numbers in (("Human-Curated Static Profiles", [25, 26, 27, 28, 29]),
                                   ("Batch-Generated Dynamic Profiles", [30, 31, 32])):
                node = profiles.get(key(label))
                if label.startswith("Batch-") and node is None:
                    node = profiles.get(key("Betch-Generated Dynamic Profiles"))
                check(node and [p["number"] for p in node["papers"] if p["origin"] == "figure"] == numbers,
                      f"incorrect publications under {label}")
        parents = {n["parentId"] for n in nodes}
        check(all(n["id"] in parents or n["papers"] for n in nodes), "topic without supporting studies")
        anchors = f"{len(expected_roots)} 个原文主题及末级论文覆盖"
    elif paper == MITIGATION_PAPER:
        verify_mitigation_figure(result, refs)
        anchors = "Figure 1 两条主分支、RAG 四阶段及 32 个方法的书目归属"
    elif figure:
        roots = [node["label"] for node in nodes if node["parentId"] is None]
        check(roots == ["Hallucination Causes (§3)", "Hallucination Detection and Benchmarks(§4)",
                        "Hallucination Mitigation (§5)"], "original figure branches changed")
        leaf = next((node for node in nodes if node["label"] == "Factuality Hallucination Detection"), None)
        check(leaf and [p["number"] for p in leaf["papers"] if p["origin"] == "figure"] == [74, 205, 216],
              "missing or reordered printed figure examples")
        anchors = "原图三分支及示例 [74, 205, 216]"
    else:
        # The source tree retains the printed outline for grounding even when the
        # public map condenses a chain of headings or removes an uncited leaf.
        raw = {n["id"]: n for n in base["nodes"]}
        edges = {(key(raw[n["parentId"]]["label"]), key(n["label"])) for n in raw.values() if n["parentId"]}
        expected = [(parent, child) for parent, children in BODY_EDGES[paper].items() for child in children]
        missing = [(parent, child) for parent, child in expected if (key(parent), key(child)) not in edges]
        check(not missing, f"missing original section relationships {missing}")
        anchors = f"{len(expected)}/{len(expected)} 条抽查父子关系"
    source = "已发布导图" if published else "Agent 缓存骨架" if checkpoint is not None else result["structure"]
    if paper == FIGURE_PAPER and not figure:
        source = "移除全部图表"
    print(f"{paper}（{source}）  {anchors}，{len(nodes)} 个节点，"
          f"{assignments} 条文献归属，{evidence_count} 处证据定位")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, default=RUNTIME / "kesearch/workspace",
                        help="Chat2Flow 本地解析任务目录")
    parser.add_argument("--paper", choices=(*PAPERS, *OPTIONAL_PAPERS), action="append",
                        help="只复验指定论文，可多次指定")
    parser.add_argument("--published", action="store_true", help="直接检查已生成的导图及文献归属")
    args = parser.parse_args()
    jobs = locate(args.workspace.resolve(), args.paper or PAPERS)
    sys.dont_write_bytecode = True
    sys.path[:0] = [str(ROOT / "services/kesearch"), str(ROOT / "services/kesearch/Deal_survey/src")]
    papers = args.paper or [paper for paper in (*PAPERS, *OPTIONAL_PAPERS) if paper in jobs]
    for paper in papers:
        job = jobs[paper]
        try:
            # build_survey_map and expand_survey_map run without a model and only read original inputs.
            verify(job, paper, figure=paper in (FIGURE_PAPER, MITIGATION_PAPER, PLANNING_PAPER), published=args.published)
            if args.published:
                continue
            if paper == FOUNDATION_PAPER and (job / "survey-map.json").is_file():
                base = json.loads((job / "survey-map.json").read_text())["map"]
                verify(job, paper, figure=False, checkpoint=base)
            if paper == FIGURE_PAPER:
                with TemporaryDirectory() as temp:
                    reader = json.loads((job / "reader.json").read_text())
                    for section in reader["sections"]:
                        section["blocks"] = [b for b in section["blocks"] if b["type"] == "text"]
                    path = Path(temp)
                    (path / "reader.json").write_text(json.dumps(reader))
                    verify(path, paper, figure=False)
        except ModuleNotFoundError as exc:
            raise SystemExit(f"缺少 {exc.name}。请使用已安装 Chat2Flow Python 服务依赖的环境运行。") from exc
        except ValueError as exc:
            raise SystemExit(f"{paper} 校验失败：{exc}") from exc


if __name__ == "__main__":
    main()
