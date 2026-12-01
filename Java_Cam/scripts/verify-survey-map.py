#!/usr/bin/env python3
"""Rebuild four local survey maps offline and repeat the figure-based example with all figures removed.

Run with the KESearch Python dependencies installed: python scripts/verify-survey-map.py
"""
import argparse
from collections import defaultdict
import json
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
FIGURE_PAPER = "2311.05232"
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


def check(condition, message):
    if not condition:
        raise ValueError(message)


def key(label):
    return re.sub(r"[^\w]", "", label.casefold())


def locate(workspace):
    jobs = {}
    required = ("reader.json", "source.pdf", "reading/survey.json", "cloud/result.zip")
    for manifest in sorted(workspace.glob("*/job.json")):
        job = json.loads(manifest.read_text())
        paper = job.get("paper_id")
        if paper in BODY_EDGES and all((manifest.parent / path).is_file() for path in required):
            jobs[paper] = manifest.parent
    missing = [paper for paper in BODY_EDGES if paper not in jobs]
    if missing:
        raise SystemExit(f"缺少本地解析样本 {', '.join(missing)}。请先在阅读器完成这些论文的解析，"
                         f"或用 --workspace 指定含完整解析产物的目录。当前目录为 {workspace}")
    return jobs


def verify(folder, paper, figure):
    from deal_survey.reader import reference_catalogue
    from survey_map import Sources, build_survey_map
    from survey_expansion import expand_survey_map

    reader = json.loads((folder / "reader.json").read_text())
    result = expand_survey_map(folder, build_survey_map(folder))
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
    edges = set()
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
        if node["parentId"] is not None:
            edges.add((key(by_id[node["parentId"]]["label"]), key(label)))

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

    if figure:
        roots = [node["label"] for node in nodes if node["parentId"] is None]
        check(roots == ["Hallucination Causes (§3)", "Hallucination Detection and Benchmarks(§4)",
                        "Hallucination Mitigation (§5)"], "original figure branches changed")
        leaf = next((node for node in nodes if node["label"] == "Factuality Hallucination Detection"), None)
        check(leaf and [p["number"] for p in leaf["papers"] if p["origin"] == "figure"] == [74, 205, 216],
              "missing or reordered printed figure examples")
        anchors = "原图三分支及示例 [74, 205, 216]"
    else:
        expected = [(parent, child) for parent, children in BODY_EDGES[paper].items() for child in children]
        missing = [(parent, child) for parent, child in expected if (key(parent), key(child)) not in edges]
        check(not missing, f"missing original section relationships {missing}")
        anchors = f"{len(expected)}/{len(expected)} 条抽查父子关系"
    source = "移除全部图表" if paper == FIGURE_PAPER and not figure else result["structure"]
    print(f"{paper}（{source}）  {anchors}，{len(nodes)} 个节点，"
          f"{assignments} 条文献归属，{evidence_count} 处证据定位")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, default=ROOT / "data/kesearch/workspace",
                        help="KESearch 本地解析任务目录")
    jobs = locate(parser.parse_args().workspace.resolve())
    sys.dont_write_bytecode = True
    sys.path[:0] = [str(ROOT / "services/kesearch"), str(ROOT / "reference/KESearch/Deal_survey/src")]
    for paper in BODY_EDGES:
        job = jobs[paper]
        try:
            # build_survey_map and expand_survey_map run without a model and only read original inputs.
            verify(job, paper, figure=paper == FIGURE_PAPER)
            if paper == FIGURE_PAPER:
                with TemporaryDirectory() as temp:
                    reader = json.loads((job / "reader.json").read_text())
                    for section in reader["sections"]:
                        section["blocks"] = [b for b in section["blocks"] if b["type"] == "text"]
                    path = Path(temp)
                    (path / "reader.json").write_text(json.dumps(reader))
                    verify(path, paper, figure=False)
        except ModuleNotFoundError as exc:
            raise SystemExit(f"缺少 {exc.name}。请使用已安装 KESearch 依赖的 Python 环境运行。") from exc
        except ValueError as exc:
            raise SystemExit(f"{paper} 校验失败：{exc}") from exc


if __name__ == "__main__":
    main()
