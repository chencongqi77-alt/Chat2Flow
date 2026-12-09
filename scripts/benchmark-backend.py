#!/usr/bin/env python3
"""Compare matching Spring instances backed by disposable MySQL + installed demo files (Linux)."""
import argparse
import ctypes
import hashlib
import json
import math
import os
import re
import shutil
import statistics
import struct
import subprocess
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests


def percentile(values, fraction):
    return round(sorted(values)[math.ceil(fraction * len(values)) - 1], 3)


class Opens:
    def __init__(self, path):
        libc = ctypes.CDLL(None, use_errno=True)
        self.fd = libc.inotify_init1(os.O_NONBLOCK)
        if self.fd < 0 or libc.inotify_add_watch(self.fd, os.fsencode(path), 0x20 | 0x10) < 0:
            raise OSError(ctypes.get_errno(), "inotify")
    def drain(self):
        count = 0
        while True:
            try:
                events = os.read(self.fd, 65536)
            except BlockingIOError:
                return count
            offset = 0
            while offset < len(events):
                _, mask, _, length = struct.unpack_from("iIII", events, offset)
                count += bool(mask & 0x20)
                offset += 16 + length


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--mode", choices=["baseline", "candidate"], required=True)
    ap.add_argument("--url", required=True)
    ap.add_argument("--data", type=Path, required=True, help="isolated javacam.data-dir containing installed demo jobs")
    ap.add_argument("--db-container", required=True, help="disposable MySQL, supply root credential in MYSQL_PWD")
    ap.add_argument("--database", required=True)
    ap.add_argument("--redis-container", help="disposable cache for cold samples")
    ap.add_argument("--exercise-redis-outage", action="store_true", help="stop then restart the disposable Redis container")
    ap.add_argument("--management-url", help="optional private actuator listener")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--samples", type=int, default=40)
    args = ap.parse_args()
    def sql(statement):
        return subprocess.run(["docker", "exec", "-i", "-e", "MYSQL_PWD", args.db_container,
                               "mysql", "-uroot", "-BNr", args.database], input=statement, text=True,
                              check=True, capture_output=True).stdout.strip()

    def select_count(pattern):
        return int(sql(f"""SELECT COALESCE(SUM(COUNT_STAR),0) FROM performance_schema.events_statements_summary_by_digest
                WHERE schema_name=DATABASE() AND digest_text LIKE 'SELECT%' AND digest_text LIKE '%`{pattern}%';"""))

    client = requests.Session()
    client.trust_env = False
    username = "bench_" + uuid.uuid4().hex[:20]
    password = uuid.uuid4().hex
    def call(method, path, **kwargs):
        res = client.request(method, args.url + path, timeout=45, **kwargs)
        res.raise_for_status()
        return res
    def csrf():
        return {"X-CSRF-TOKEN": call("GET", "/api/session").json()["csrf"]}

    workspace = args.data / "workspace"
    demo = workspace / "8ef46d8ece44596a9a317cd44cc1fc7f"
    run_id = uuid.uuid4().hex
    folder = workspace / run_id
    folder.mkdir()
    outputs = {"mode": args.mode, "samples": args.samples, "results": {}}
    watch = None
    # Save the consumers' original state. No global counters are cleared.
    consumers = sql("""SELECT name FROM performance_schema.setup_consumers WHERE enabled='NO'
              AND name IN ('events_transactions_history_long','events_statements_history_long')""").splitlines()
    try:
        for name in consumers:
            sql(f"UPDATE performance_schema.setup_consumers SET enabled='YES' WHERE name='{name}'")
        for filename in ["source.pdf", "reader.json"]:
            shutil.copyfile(demo / filename, folder / filename)
        (folder / "job.json").write_text(json.dumps({"id": run_id, "filename": "benchmark.pdf", "title": "benchmark"}))
        version = hashlib.sha256((folder / "source.pdf").read_bytes()).hexdigest()
        outputs["fixture"] = {"pdfBytes": (folder / "source.pdf").stat().st_size, "sha256": version}
        watch = Opens(folder / "source.pdf")
        call("POST", "/api/session/register", json={"username": username, "password": password}, headers=csrf())
        call("POST", "/api/session/login", data={"username": username, "password": password}, headers=csrf())
        sql(f"""INSERT INTO library_job(id,owner_key,filename,document_version,dispatched,status,stage)
             VALUES('{run_id}','user:{username}','benchmark.pdf','{version}',1,'ready','ready')""")
        for turns in [1, 120]:
            chat = str(uuid.uuid4())
            sql(f"""INSERT INTO survey_chat(username,job_id,id,document_version,title)
                    VALUES('{username}','{run_id}','{chat}','{version}','benchmark');
                    INSERT INTO survey_chat_turn(chat_seq,id,request_hash,prompt,answer,section_ids,status)
                    WITH RECURSIVE series AS (SELECT 1 n UNION ALL SELECT n+1 FROM series WHERE n < {turns})
                    SELECT LAST_INSERT_ID(),UUID(),REPEAT('1',64),REPEAT('P',128),REPEAT('A',512),JSON_ARRAY(),'ready' FROM series""")
            path = f"/api/jobs/{run_id}/chats/{chat}" + ("/status" if args.mode == "candidate" else "")
            for concurrency in [1, 5, 10]:
                for _ in range(4): call("GET", path)
                watch.drain()
                before = select_count("survey_chat")
                data = measure(lambda: call("GET", path), args.samples, concurrency)
                data.update(pdfOpenEvents=watch.drain(), chatSelects=select_count("survey_chat")-before)
                outputs["results"][f"chat.{turns}.{concurrency}"] = data
        for endpoint in ["taxonomy", "surveys"]:
            path = "/api/" + endpoint
            expected = call("GET", path).json()
            for concurrency in [1, 5, 10]:
                before = select_count("catalog_")
                data = measure(lambda: call("GET", path), args.samples, concurrency)
                data["catalogSelects"] = select_count("catalog_") - before
                outputs["results"][f"{endpoint}.warm.{concurrency}"] = data
            if args.redis_container:
                def evict():
                    # Only this disposable instance's bounded public keys. Leave all other keys intact.
                    pattern = "chat2flow:catalog:v1:*:" + ("first-page" if endpoint == "surveys" else "taxonomy")
                    cmd = ["docker", "exec", args.redis_container, "redis-cli"]
                    keys = subprocess.check_output(cmd + ["--scan", "--pattern", pattern], text=True).splitlines()
                    if keys: subprocess.run(cmd + ["del", *keys], capture_output=True, check=True)
                samples = []
                for _ in range(15):
                    evict()
                    start = time.perf_counter()
                    response = call("GET", path)
                    samples.append(round((time.perf_counter()-start)*1000, 3))
                    assert response.json() == expected
                outputs["results"][endpoint + ".redis-cold"] = {"ms": samples, "p95ms": percentile(samples,.95)}
        if args.exercise_redis_outage:
            if not args.redis_container:
                raise ValueError("the outage test requires --redis-container")
            expected = call("GET", "/api/taxonomy").json()
            subprocess.run(["docker","stop",args.redis_container], capture_output=True, check=True)
            try:
                before = select_count("catalog_")
                start = time.perf_counter()
                for _ in range(12):
                    assert call("GET", "/api/taxonomy").json() == expected
                outputs["results"]["redis.outage"] = {"successfulFallbackRequests":12,
                    "catalogSelects":select_count("catalog_") - before,
                    "elapsedMs":round((time.perf_counter()-start)*1000, 2)}
            finally:
                subprocess.run(["docker","start",args.redis_container], capture_output=True, check=True)
            time.sleep(2.3)
            assert call("GET", "/api/taxonomy").json() == expected
        if args.management_url:
            metrics = requests.get(args.management_url+"/actuator/prometheus", timeout=6)
            metrics.raise_for_status()
            outputs["cacheCounters"] = [line for line in metrics.text.splitlines()
                    if line.startswith("chat2flow_catalog_cache_total{")]
        refs = f"/api/references/groups?jobId={run_id}"
        txn_sql = """SELECT ROUND(t.timer_wait/1e9,3)
          FROM performance_schema.events_transactions_history_long t
          WHERE t.timer_end > {mark} AND EXISTS(
            SELECT 1 FROM performance_schema.events_statements_history_long s
            WHERE s.thread_id=t.thread_id AND s.event_id BETWEEN t.event_id AND t.end_event_id
            AND s.digest_text LIKE 'SELECT%FROM `reference_import`%FOR UPDATE%') ORDER BY t.timer_start"""
        def pool_counts():
            page = requests.get(args.management_url+"/actuator/prometheus", timeout=8)
            page.raise_for_status()
            return {name:float(re.search(r"^hikaricp_connections_acquire_seconds_"+name+r"\{[^}]+\} (\S+)",
                                         page.text, re.M)[1]) for name in ("sum","count")}
        imports = []
        pool_start = None
        for index in range(12):
            if index == 4 and args.management_url: pool_start = pool_counts()
            sql(f"DELETE FROM reference_import WHERE source_key='job:{run_id}'")
            mark = sql("SELECT COALESCE(MAX(timer_end),0) FROM performance_schema.events_transactions_history_long")
            group = measure(lambda: call("GET",refs), 5, 5)
            group["transactionMs"] = [float(x) for x in sql(txn_sql.format(mark=mark)).splitlines()]
            assert sql(f"SELECT source_count FROM reference_import WHERE source_key='job:{run_id}'") != ""
            if not group["transactionMs"]:
                raise RuntimeError("MySQL transaction instrumentation missing")
            if index >= 4: imports.append(group)
        outputs["results"]["reference.concurrent-import"] = imports
        if pool_start:
            end = pool_counts()
            outputs["referenceWindowPoolAcquisitions"] = int(end["count"] - pool_start["count"])
            outputs["referenceWindowPoolAcquireMs"] = round((end["sum"] - pool_start["sum"]) * 1000, 3)
        catalog_index = " FORCE INDEX(catalog_recent)" if args.mode == "candidate" else ""
        chat_index = " FORCE INDEX(chat_recent)" if args.mode == "candidate" else ""
        outputs["explain"] = {"catalog": sql("EXPLAIN SELECT id,title,year FROM catalog_paper"+catalog_index+" WHERE active=1 ORDER BY year DESC,id LIMIT 20"),
                "chatLatest": sql("EXPLAIN SELECT seq FROM survey_chat_turn"+chat_index+" WHERE chat_seq=(SELECT MAX(seq) FROM survey_chat) ORDER BY seq DESC LIMIT 1")}
    finally:
        for name in consumers:
            sql(f"UPDATE performance_schema.setup_consumers SET enabled='NO' WHERE name='{name}'")
        sql(f"""DELETE FROM reference_import WHERE source_key='job:{run_id}'; DELETE FROM library_job WHERE id='{run_id}';
                DELETE FROM survey_chat WHERE username='{username}'; DELETE FROM library_user WHERE username='{username}'""")
        if watch: os.close(watch.fd)
        shutil.rmtree(folder)
    args.out.write_text(json.dumps(outputs, indent=2) + "\n")


def measure(request, n, concurrency):
    def run(_):
        start = time.perf_counter()
        result = request()
        return (time.perf_counter() - start) * 1000, len(result.content), hashlib.sha256(result.content).hexdigest()
    with ThreadPoolExecutor(max_workers=concurrency) as pool:
        start = time.perf_counter()
        samples = list(pool.map(run, range(n)))
        elapsed = time.perf_counter() - start
    times, lengths, hashes = zip(*samples)
    assert len(set(hashes)) == 1, "inconsistent response"
    return {"ms": [round(x,3) for x in times], "p50ms": round(statistics.median(times),3),
            "p95ms": percentile(times,.95), "reqPerSec": round(n/elapsed,1), "bytes": lengths[0]}


if __name__ == "__main__":
    main()
