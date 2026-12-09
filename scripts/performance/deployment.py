"""Measure restart and readiness on a named, disposable production Compose deployment."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import time
from urllib.request import ProxyHandler, build_opener

ROOT = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--project", required=True, help="Test project to stop and start")
parser.add_argument("--web", required=True)
parser.add_argument("--rounds", type=int, default=3)
parser.add_argument("--output", type=Path, required=True)
args = parser.parse_args()
env = dict(os.environ, COMPOSE_PROJECT_NAME=args.project)
client = build_opener(ProxyHandler({}))


def stack(*cmd, capture=False):
    return subprocess.run([ROOT / "scripts/prod.sh", "compose", *cmd], cwd=ROOT, env=env, check=True,
                          text=True, stdout=subprocess.PIPE if capture else subprocess.DEVNULL).stdout


def stats():
    names = stack("ps", "--format", "{{.Name}}", capture=True).splitlines()
    out = subprocess.check_output(["docker", "stats", "--no-stream", "--format", "{{json .}}", *names], text=True)
    return {o["Name"].removeprefix(args.project + "-"): o["MemUsage"].split("/")[0].strip()
            for o in map(json.loads, out.splitlines())}


measured = []
for i in range(args.rounds):
    stack("stop")
    start = time.monotonic()
    stack("up", "-d", "--no-build", "--wait", "--wait-timeout", "240")
    with client.open(args.web.rstrip("/") + "/api/status", timeout=12) as r:
        status = json.load(r)
    assert all(status[s]["status"] == "up" for s in ("database", "kesearch"))
    measured.append({"elapsedSeconds": round(time.monotonic()-start, 3),
                     "services": {s: v["status"] for s, v in status.items()}, "memory": stats()})
targets = json.loads(stack("exec", "-T", "prometheus", "wget", "-qO-", "http://localhost:9090/api/v1/targets", capture=True))
scrapes = {s["labels"]["job"]: s["health"] for s in targets["data"]["activeTargets"]}
assert set(scrapes) == {"java", "kesearch", "rabbitmq"}
# The first scrape after the last restart can occur after Compose readiness.
for i in range(15):
    if set(scrapes.values()) == {"up"}: break
    time.sleep(1)
    targets = json.loads(stack("exec", "-T", "prometheus", "wget", "-qO-", "http://localhost:9090/api/v1/targets", capture=True))
    scrapes = {s["labels"]["job"]: s["health"] for s in targets["data"]["activeTargets"]}
assert set(scrapes.values()) == {"up"}
args.output.write_text(json.dumps({"cache": "existing image layers and initialized volumes", "samples": measured,
                                   "scrapeTargets": scrapes}, indent=2) + "\n")
