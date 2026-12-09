"""Prepare an actual catalog publication in a dedicated KESearch test workspace."""
import argparse
import json
from pathlib import Path
from time import monotonic, sleep

from catalog_jobs import WorkbenchStore, configured_parser, load_papers
from survey_map_jobs import SurveyMapJobs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--paper", required=True)
    parser.add_argument("--workspace", required=True, type=Path)
    args = parser.parse_args()
    args.workspace.mkdir(parents=True, exist_ok=True)
    graphs = SurveyMapJobs()
    store = WorkbenchStore(args.workspace, load_papers())
    try:
        start = monotonic()
        job = store.open_paper(args.paper)
        while job["status"] not in {"ready", "failed"}:
            if monotonic() - start > 1800:
                raise TimeoutError("Catalog publication did not complete within 30 minutes")
            sleep(1)
            job = store.get(job["id"])
        if job["status"] != "ready":
            raise RuntimeError(job["message"])
        folder = args.workspace / job["id"]
        graphs.ensure(folder, synchronous=True)
        reader = json.loads((folder / "reader.json").read_text())
        graph = json.loads((folder / "survey-map-expanded.json").read_text())["map"]
        print(json.dumps({"paper": args.paper, "id": job["id"], "parser": job.get("parser", configured_parser()),
                          "sections": len(reader["sections"]), "references": len(reader["references"]),
                          "nodes": len(graph["nodes"])}))
    finally:
        store.close()
        graphs.close()


if __name__ == "__main__":
    main()
