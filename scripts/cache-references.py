#!/usr/bin/env python3
"""Cache publisher-deposited Crossref bibliographies for named Chat2Flow catalogue DOIs."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
import time
from tempfile import NamedTemporaryFile
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]


def retrieve(paper_id, directory, refresh=False):
    target = directory / (hashlib.sha256(paper_id.encode()).hexdigest() + ".json")
    if target.exists() and not refresh:
        try:
            cached = json.loads(target.read_text())
        except (UnicodeError, json.JSONDecodeError):
            cached = {}
        if isinstance(cached, dict) and "doi:" + str(cached.get("DOI", "")).lower() == paper_id and isinstance(cached.get("reference"), list):
            print(paper_id, len(cached["reference"]), "(cached)", flush=True)
            return
    request = Request("https://api.crossref.org/works/" + quote(paper_id[4:], safe="/"),
                      headers={"User-Agent": "Chat2Flow-SurveyLibrary/1.0"})
    for attempt in range(4):
        try:
            with urlopen(request, timeout=30) as reply:
                record = json.load(reply)["message"]
            break
        except (HTTPError, URLError, TimeoutError) as error:
            if attempt == 3 or isinstance(error, HTTPError) and error.code not in (408, 429, 500, 502, 503, 504):
                raise
            retry = error.headers.get("Retry-After", "") if isinstance(error, HTTPError) else ""
            if retry and (not retry.isdecimal() or int(retry) > 60):
                raise
            time.sleep(max(2 ** attempt, int(retry or 0)))
    if "doi:" + record["DOI"].lower() != paper_id:
        raise ValueError("Crossref returned a different source DOI")
    record.setdefault("reference", [])
    if not isinstance(record["reference"], list):
        raise ValueError("Invalid Crossref reference list")
    with NamedTemporaryFile(mode="w", dir=directory, delete=False) as temp:
        try:
            json.dump({key: record[key] for key in ("DOI", "title", "reference-count", "reference") if key in record}, temp, ensure_ascii=False)
            temp.flush()
            os.fsync(temp.fileno())
            os.replace(temp.name, target)
        finally:
            Path(temp.name).unlink(missing_ok=True)
    print(paper_id, len(record["reference"]), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--refresh", action="store_true", help="Refresh just the selected cached records")
    parser.add_argument("paper_id", nargs="+", help="Exact doi:... ID from SurveyLibrary/index.json")
    args = parser.parse_args()
    index = ROOT / "data/SurveyLibrary/index.json"
    if not index.is_file():
        index = ROOT / "reference/KESearch/SurveyLibrary/index.json"
    papers = {row["id"] for row in json.loads(index.read_text())}
    ids = list(dict.fromkeys(args.paper_id))
    if any(p not in papers or not p.startswith("doi:") for p in ids):
        parser.error("Each input must be a DOI in this catalogue")
    directory = ROOT / "data/kesearch/bibliographies"
    directory.mkdir(parents=True, exist_ok=True)
    failed = False
    for paper_id in ids:
        try:
            retrieve(paper_id, directory, args.refresh)
        except (OSError, ValueError, KeyError) as exc:
            print(paper_id, exc, file=sys.stderr)
            failed = True
    sys.exit(int(failed))
