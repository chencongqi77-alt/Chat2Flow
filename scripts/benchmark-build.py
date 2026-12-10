"""Compare warm development builds with the pinned baseline in independent temporary trees."""
import argparse
import json
import os
import shutil
import statistics
import subprocess
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASE = "30237734e0925533b8e8106096dac340cfe434d3"


def prepare(stage, baseline):
    files = ["backend", "frontend", "scripts", "data/SurveyLibrary/index.json", "data/SurveyLibrary/taxonomy.json"]
    stage.mkdir()
    if baseline:
        with subprocess.Popen(["git", "archive", BASE, "--", *files], cwd=ROOT, stdout=subprocess.PIPE) as git:
            subprocess.run(["tar", "-x", "-C", stage], stdin=git.stdout, check=True)
            if git.wait():
                raise RuntimeError("Cannot read baseline")
    else:
        for name in files:
            source, dest = ROOT / name, stage / name
            if source.is_dir():
                shutil.copytree(source, dest, ignore=shutil.ignore_patterns("node_modules", "dist", "target", "__pycache__", "*.tsbuildinfo"))
            else:
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy(source, dest)
    # The historical Vite config resolves reader assets under its original layout.
    if baseline:
        reader = stage / "reference/KESearch/Deal_survey"
        reader.parent.mkdir(parents=True, exist_ok=True)
        reader.symlink_to(ROOT / "services/kesearch/Deal_survey", target_is_directory=True)



def measure(checkout, command):
    start = time.monotonic()
    subprocess.run(["bash", "-euc", "source scripts/env.sh; use_tools; " + command], cwd=checkout,
                   check=True, stdout=subprocess.DEVNULL,
                   env=dict(os.environ, JAVACAM_DB_TEST="0", JAVACAM_REDIS_TEST="0",
                            JAVACAM_GITHUB_TEST="0", JAVACAM_LIVE_FIGURE=""))
    return round(time.monotonic() - start, 3)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rounds", type=int, default=5)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = {"baseline": BASE, "rounds": args.rounds, "units": "seconds",
              "scope": "local Java package with tests and frontend typecheck/build; warm dependency caches; no services"}
    with tempfile.TemporaryDirectory(prefix="chat2flow-build-") as tmp:
        states = {}
        for side in ("before", "after"):
            stage = Path(tmp) / side
            prepare(stage, side == "before")
            java = "cd backend && ./mvnw -q -B " + ("clean " if side == "before" else "") + "package"
            npm = "cd frontend && npm ci --no-audit --no-fund --offline && npm run build"
            result[side] = {"cleanCheckout": [measure(stage, java), measure(stage, npm)], "java": [], "frontend": []}
            states[side] = (stage, java, npm if side == "before" else "cd frontend && npm run build")
        for i in range(args.rounds):
            for side in (("before", "after") if i % 2 == 0 else ("after", "before")):
                stage, java, npm = states[side]
                for key, command in (("java", java), ("frontend", npm)):
                    result[side][key].append(measure(stage, command))
        for side in states:
            runs = result[side]
            runs["medianTotalSeconds"] = statistics.median(a + b for a, b in zip(runs["java"], runs["frontend"]))
    args.output.write_text(json.dumps(result, indent=2) + "\n")


if __name__ == "__main__":
    main()
