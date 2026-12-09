"""Run from either checkout with its services/kesearch on PYTHONPATH."""
import json
import os
from pathlib import Path
import statistics
import tempfile
import time
from uuid import uuid5, NAMESPACE_URL
from catalog_jobs import WorkbenchStore, CATALOG_NAMESPACE, CATALOG_COMMIT

def sample(count):
    with tempfile.TemporaryDirectory() as tmp:
        os.environ["JAVACAM_ONLINE_PROCESSING"] = "0"
        root = Path(tmp)
        papers = {}
        for i in range(count):
            key = str(i)
            papers[key] = {}
            identity = uuid5(NAMESPACE_URL, f"{CATALOG_NAMESPACE}#{key}").hex
            folder = root / identity
            folder.mkdir()
            (folder / "job.json").write_text(json.dumps(dict(id=identity, paper_id=key, catalog_revision=CATALOG_COMMIT,
                                                             status="ready", created_at="0")))
            (folder / "reader.json").write_text('{"sections":[],"references":[]}')
        store = WorkbenchStore(root, papers)
        try:
            store.read_job(identity)
            samples = []
            for _ in range(100):
                start = time.perf_counter_ns()
                store.read_job(identity)
                samples.append((time.perf_counter_ns()-start)/1000)
            return dict(public_readers=count, requests=len(samples), unit="microseconds", samples=samples,
                        p50=statistics.median(samples), p95=sorted(samples)[94])
        finally:
            store.close()

print(json.dumps([sample(n) for n in (10,100,500)]))
