"""Time three synthetic translation requests on an explicitly configured, private worker."""
import argparse
import json
import os
from pathlib import Path
import re
import time
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--worker", required=True)
parser.add_argument("--output", type=Path, required=True)
args = parser.parse_args()
client = build_opener(ProxyHandler({}))
samples = []
url = args.worker.rstrip("/") + "/api/jobs/cd51f237d1dd5692ac87d11be4a5f2ce/translation"
for text in ("The reader shows the original page.", "A survey groups previous studies by topic.",
             "The figure compares three retrieval methods."):
    start = time.monotonic()
    request = Request(url, data=json.dumps({"text": text}).encode(),
                      headers={"X-Javacam-Worker": os.environ["JAVACAM_WORKER_TOKEN"],
                               "Content-Type": "application/json"})
    try:
        with client.open(request, timeout=65) as reply:
            result = json.load(reply)
            ok = any(isinstance(v, str) and re.search(r"[\u4e00-\u9fff]", v) for v in result.values())
            samples.append({"http": reply.status, "seconds": round(time.monotonic()-start, 3), "chineseOutput": bool(ok)})
    except HTTPError as exc:
        samples.append({"http": exc.code, "seconds": round(time.monotonic()-start, 3), "chineseOutput": False})
    if not samples[-1]["chineseOutput"]:
        break
args.output.write_text(json.dumps({"fixture": "three synthetic English sentences; configured online translation",
                                   "samples": samples}, indent=2) + "\n")
if len(samples) != 3 or not all(row["chineseOutput"] for row in samples):
    raise SystemExit("The configured provider did not return the expected translations")
