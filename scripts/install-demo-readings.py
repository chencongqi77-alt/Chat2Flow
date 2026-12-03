#!/usr/bin/env python3
"""Install the three published catalogue readers using the PDFs from this checkout."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
from tempfile import TemporaryDirectory
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
LIBRARY = ROOT / "data/SurveyLibrary"
READINGS = {
    "2604.15951v2": "cd51f237d1dd5692ac87d11be4a5f2ce",
    "2311.05232v2": "70ae000faabf584bb6ef0bac08d87b8f",
    "2601.17717v3": "8ef46d8ece44596a9a317cd44cc1fc7f",
}
PUBLIC_VIEWS = ("architecture.json", "evolution-notes.json", "survey-map.json")
REQUIRED = {"job.json", "reader.json", "reading/reading.md", "reading/survey.json",
            "cloud/full.md", "cloud/result.zip", *("demo/" + name for name in PUBLIC_VIEWS)}


def checksum(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def passages(reader):
    # Bibliographic link checks can update a reader without changing its PDF text or anchors.
    return [(s["id"], s.get("parent_id"), s.get("blocks")) for s in reader["sections"]]


def install(workspace, edition, job_id):
    job_folder = workspace / job_id
    archive = LIBRARY / "demo-readings" / (edition + ".zip")
    pdf = LIBRARY / "papers" / (edition + ".pdf")
    with ZipFile(archive) as bundle:
        members = set(bundle.namelist())
        if not REQUIRED <= members or any(not re.fullmatch(r"assets/[a-f0-9]{64}\.(?:png|jpg|jpeg|webp|gif)", m)
                                          for m in members - REQUIRED):
            raise ValueError(f"演示读本内容无效：{edition}")
        metadata = json.loads(bundle.read("job.json"))
        if (metadata["id"] != job_id or metadata["filename"] != pdf.name
                or metadata["paper_id"] != edition.split("v")[0]):
            raise ValueError(f"演示读本与馆藏条目不一致：{edition}")
        source = json.loads(bundle.read("reading/survey.json"))["source"]["source_sha256"]
        if job_folder.exists():
            # Never replace an existing reader or combine a different parse with these excerpts.
            local = json.loads((job_folder / "job.json").read_text())
            if (local.get("id") != job_id or local.get("paper_id") != metadata["paper_id"]
                    or not (job_folder / "source.pdf").is_file() or checksum(job_folder / "source.pdf") != source
                    or not (job_folder / "reader.json").is_file()
                    or passages(json.loads((job_folder / "reader.json").read_text())) != passages(json.loads(bundle.read("reader.json")))):
                print(f"保留本地现有解析：{metadata['title']}")
                return
            with TemporaryDirectory(dir=job_folder, prefix=".demo-") as temp:
                bundle.extractall(temp, ["demo/" + name for name in PUBLIC_VIEWS])
                staged, target = Path(temp) / "demo", job_folder / "demo"
                if target.exists():
                    for name in PUBLIC_VIEWS:
                        if not (target / name).is_file() or (target / name).read_bytes() != (staged / name).read_bytes():
                            (staged / name).replace(target / name)
                else:
                    staged.rename(target)
            return
        if not pdf.is_file() or checksum(pdf) != source:
            raise ValueError(f"请检出与演示读本对应的 PDF：{pdf.relative_to(ROOT)}")
        with TemporaryDirectory(dir=workspace, prefix=".demo-") as temp:
            staged = Path(temp) / job_id
            bundle.extractall(staged)
            shutil.copyfile(pdf, staged / "source.pdf")
            staged.rename(job_folder)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, default=ROOT / "data/kesearch/workspace")
    workspace = parser.parse_args().workspace
    workspace.mkdir(exist_ok=True, parents=True)
    for edition, job in READINGS.items():
        install(workspace, edition, job)


if __name__ == "__main__":
    main()
