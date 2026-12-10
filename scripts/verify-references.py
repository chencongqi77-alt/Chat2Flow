#!/usr/bin/env python3
"""Check local bibliography sources against the Chat2Flow groups and cursor APIs."""
import argparse
from getpass import getpass
import hashlib
import json
import math
import os
from pathlib import Path
import statistics
import sys
from time import perf_counter
from urllib.parse import urlencode
from verification_session import session, sign_in

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = Path(os.environ.get("JAVACAM_RUNTIME_DIR", ROOT / "data/runtime/dev"))
WINDOW = 12


def check(condition, message):
    if not condition:
        raise ValueError(message)


class Api:
    def __init__(self, base, username, password):
        self.base = base.rstrip("/")
        self.client = session()
        sign_in(self.client, self.base, username, password)
        self.page_times = []

    def get(self, path, **params):
        started = perf_counter()
        with self.client.open(self.base + path + "?" + urlencode(params), timeout=45) as reply:
            result = json.load(reply)
        elapsed = (perf_counter() - started) * 1000
        if path == "/api/references":
            self.page_times.append(elapsed)
        return result, elapsed


def traverse(api, source, group=None):
    cursor = 0
    rows = []
    parameters = source if group is None else {**source, "group": group}
    while True:
        result, _ = api.get("/api/references", **parameters, after=cursor, limit=WINDOW)
        items = result["items"]
        check(len(items) <= WINDOW, "response exceeds requested window")
        for item in items:
            ordinal = item["ordinal"]
            check(ordinal > cursor, "non-increasing bibliography ordinal")
            check(item["entry"].strip() and item["targetId"].strip(), "empty entry or identifier")
            check(item["direction"] == "references", "invalid direction")
            if group is not None:
                check(item["groupId"] == group, "page includes an item from a different group")
            cursor = ordinal
        rows.extend(items)
        next_cursor = result.get("nextCursor")
        if next_cursor is None:
            check(len(rows) == result["total"], "incomplete final page")
            break
        check(items and next_cursor == cursor and len(rows) < result["total"], "invalid continuation cursor")
        cursor = next_cursor
    check(len({row["targetId"] for row in rows}) == len(rows), "duplicate work in list")
    return rows


def verify(api, params, source_count, reported, pages=None):
    start, first_ms = api.get("/api/references/groups", **params)
    check(start["sourceCount"] == source_count, "source count differs from cached original")
    if reported is not None:
        check(start["reportedCount"] == reported, "reported count differs from publisher")
    check(start["documentVersion"], "missing document version")
    groups = start["groups"]
    check(len({g["id"] for g in groups}) == len(groups), "duplicate group ID")
    check(all(g["label"] and g["count"] > 0 for g in groups), "group has no label or count")
    all_rows = traverse(api, params)
    check(len(all_rows) == start["total"] <= source_count, "bibliography count differs")
    by_group = []
    for group in groups:
        rows = traverse(api, params, group["id"])
        check(len(rows) == group["count"], "incomplete group")
        by_group.extend(rows)
    check(sorted(by_group, key=lambda row:row["ordinal"]) == all_rows,
          "expanded groups differ from complete list")
    if pages is not None:
        for row in all_rows:
            for quote in row["evidence"]:
                check(quote["text"].strip() and 1 <= quote["page"] <= pages,
                      "invalid reading evidence or physical page")

    repeat, cache_ms = api.get("/api/references/groups", **params)
    check(start == repeat, "cached import changed the version, counts or grouping")
    first, _ = api.get("/api/references", **params, after=0, limit=WINDOW)
    check(first["items"] == all_rows[:WINDOW], "repeating a cursor changed its records")
    return {"id": next(iter(params.values())), "source": source_count, "reported": reported,
            "works": len(all_rows), "groups": len(groups), "firstGroupMs": round(first_ms, 1),
            "cachedGroupsMs": round(cache_ms, 1)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:" + os.getenv("BACKEND_PORT", "8080"))
    parser.add_argument("--cache-dir", type=Path, default=RUNTIME / "kesearch/bibliographies")
    parser.add_argument("--job", action="append", default=[], help="Also verify a real local reading job")
    parser.add_argument("--min-surveys", type=int, default=10)
    parser.add_argument("--username", default=os.getenv("KESEARCH_TEST_USERNAME"),
                        help="Existing Chat2Flow account (or KESEARCH_TEST_USERNAME). Set KESEARCH_TEST_PASSWORD for noninteractive runs.")
    args = parser.parse_args()
    if not args.username:
        parser.error("supply --username or KESEARCH_TEST_USERNAME for an existing reader account")
    password = os.getenv("KESEARCH_TEST_PASSWORD")
    if not password:
        if not sys.stdin.isatty():
            parser.error("set KESEARCH_TEST_PASSWORD for noninteractive login")
        password = getpass("Chat2Flow password: ")
    api = Api(args.base_url, args.username, password)
    counts = []
    cached_sources = sorted(args.cache_dir.glob("*.json"))
    check(len(cached_sources) >= args.min_surveys,
          "insufficient publisher caches; run scripts/cache-references.py with real catalogue DOI IDs")
    for path in cached_sources:
        source = json.loads(path.read_text(encoding="utf-8"))
        survey = "doi:" + source["DOI"].lower()
        check(path.stem == hashlib.sha256(survey.encode()).hexdigest(), "cache key does not match survey DOI")
        counts.append(len(source["reference"]))
        result = verify(api, {"surveyId":survey,"publisherOnly":"true"}, counts[-1], source.get("reference-count"))
        print(json.dumps(result, ensure_ascii=False), flush=True)
    for job in args.job:
        check(len(job) == 32 and all(char in "0123456789abcdef" for char in job), "invalid job ID")
        folder = RUNTIME / "kesearch/workspace" / job
        paper_id = json.loads((folder / "job.json").read_text()).get("paper_id")
        check(paper_id, "job is not from SurveyLibrary")
        reader = json.loads((folder / "reader.json").read_text(encoding="utf-8"))
        result = verify(api, {"jobId":job}, len(reader["references"]), None, reader["pages"])
        if not (args.cache_dir / (hashlib.sha256(paper_id.encode()).hexdigest() + ".json")).exists():
            by_paper, _ = api.get("/api/references/groups", surveyId=paper_id)
            by_job, _ = api.get("/api/references/groups", jobId=job)
            check(by_paper == by_job and by_job["jobId"] == job,
                  "survey link does not resolve to the same PDF evidence")
            result["surveyEvidenceJob"] = job
        print(json.dumps(result), flush=True)
    check(args.min_surveys <= 1 or len(set(counts)) > 1, "expected several bibliography sizes")
    times = sorted(api.page_times)
    print(json.dumps({"surveys":len(cached_sources), "jobs":len(args.job), "window":WINDOW,
                      "pageRequests":len(times), "medianPageMs":round(statistics.median(times),1),
                      "p95PageMs":round(times[math.ceil(len(times)*0.95)-1],1)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
