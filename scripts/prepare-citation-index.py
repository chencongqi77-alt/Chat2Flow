"""Build the public bibliography snapshot from a research export (2026-12-09 format)."""
import argparse
import csv
import gzip
import json
import re
from collections import defaultdict
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import quote


ROOT = Path(__file__).resolve().parents[1]


def rows(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        yield from csv.DictReader(stream)


def title_year(title, year):
    return (" ".join(title.casefold().split()).rstrip("."), year)


def exported_url(row):
    arxiv = row["arXiv"].strip()
    if re.fullmatch(r"(?:[a-z.-]+/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?", arxiv, re.I):
        return "https://arxiv.org/abs/" + arxiv
    doi = row["DOI"].strip()
    if re.fullmatch(r"10\.\d{4,9}/[^\s]+", doi, re.I):
        return "https://doi.org/" + quote(doi, safe="/:;()")
    url = row["链接"].strip()
    return url if url.startswith(("https://", "http://")) else None


def build(directory, output):
    catalog = json.loads((ROOT / "data/SurveyLibrary/index.json").read_text(encoding="utf-8"))
    active_ids = {paper["id"] for paper in catalog}
    papers = {row["id"]: row["sourceId"] for row in rows(directory / "papers.csv")
              if row["sourceId"] in active_ids}
    works = {row["id"]: row for row in rows(directory / "references.csv")
             if row["公开判定"] == "PUBLIC" and row["标题"].strip()}
    verified_path = ROOT / "services/kesearch/verified_reference_sources.json"
    verified = {title_year(r["title"], r["year"]): r["url"] for r in json.loads(verified_path.read_text())}
    urls = {work: exported_url(row) for work, row in works.items()}
    candidates = defaultdict(set)
    for work, row in works.items():
        if urls[work] and row["年份"]:
            candidates[title_year(row["标题"], row["年份"])].add(urls[work])
    citing = defaultdict(set)
    for row in rows(directory / "citations.csv"):
        work = row["合并后ID"]
        source = papers.get(row["综述ID"])
        if source and work in works and row["合并后公开判定"] == "PUBLIC":
            citing[work].add(source)
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as temporary:
        snapshot = Path(temporary) / output.name
        with snapshot.open("wb") as raw, gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as out:
            for work, paper_ids in sorted(citing.items()):
                row = works[work]
                title = row["标题"].strip()
                key = title_year(title, row["年份"])
                url = verified.get(key) or urls[work]
                if not url and len(candidates[key]) == 1:
                    url = next(iter(candidates[key]))
                record = dict(id=work, title=title, url=url, surveys=sorted(paper_ids))
                line = json.dumps(record, ensure_ascii=False, separators=(",", ":"))
                out.write((line + "\n").encode())
        snapshot.replace(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("export", type=Path)
    parser.add_argument("--output", type=Path, default=ROOT /
                        "backend/src/main/resources/bibliography/public-citations.jsonl.gz")
    args = parser.parse_args()
    build(args.export, args.output)
