#!/usr/bin/env python3
"""Install the three published catalogue readers using the PDFs from this checkout."""
import argparse
import fcntl
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory, mkdtemp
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


def ensure_checkout():
    files = [LIBRARY / directory / (edition + extension) for edition in READINGS
             for directory, extension in (("demo-readings", ".zip"), ("papers", ".pdf"))]
    missing = [str(path.relative_to(ROOT)) for path in files if not path.is_file()]
    if not missing:
        return
    if shutil.which("git"):
        entries = subprocess.run(["git", "ls-files", "-t", "--", *missing], cwd=ROOT,
                                 capture_output=True, text=True)
        sparse = [line[2:] for line in entries.stdout.splitlines() if line.startswith("S ")]
        if sparse:
            cone = subprocess.run(["git", "config", "--bool", "core.sparseCheckoutCone"],
                                  cwd=ROOT, capture_output=True, text=True)
            args = ["git", "sparse-checkout", "add", "--stdin"]
            if cone.stdout.strip() == "true":
                args.append("--skip-checks")
            else:
                sparse = ["/" + path for path in sparse]
            subprocess.run(args, cwd=ROOT, input="\n".join(sparse) + "\n", text=True, check=True)
    absent = [path for path in missing if not (ROOT / path).is_file()]
    if absent:
        raise ValueError("缺少演示读本文件。请恢复当前版本的这些文件后再启动：\n" + "\n".join(absent))


def read_record(path):
    try:
        data = json.loads(path.read_text())
        return data if isinstance(data, dict) else {}
    except (FileNotFoundError, ValueError):
        return {}


def publish_views(bundle, job_folder):
    with TemporaryDirectory(dir=job_folder, prefix=".demo-") as temp:
        bundle.extractall(temp, ["demo/" + name for name in PUBLIC_VIEWS])
        staged, target = Path(temp) / "demo", job_folder / "demo"
        if not target.exists():
            staged.rename(target)
            return
        for name in PUBLIC_VIEWS:
            if not (target / name).is_file() or (target / name).read_bytes() != (staged / name).read_bytes():
                (staged / name).replace(target / name)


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
        if job_folder.is_symlink():
            raise ValueError(f"演示目录是符号链接，无法安全安装：{job_folder}")
        partial = job_folder.exists()
        if partial:
            local = read_record(job_folder / "job.json")
            if local and (local.get("id") != job_id or local.get("paper_id") != metadata["paper_id"]):
                print(f"保留现有任务：{job_folder}")
                return
            existing_pdf = job_folder / "source.pdf"
            reader = read_record(job_folder / "reader.json")
            if reader.get("sections") and existing_pdf.is_file():
                if (checksum(existing_pdf) == source
                        and passages(reader) == passages(json.loads(bundle.read("reader.json"))) and local):
                    publish_views(bundle, job_folder)
                    return
                if local:
                    print(f"保留本地现有解析：{metadata['title']}")
                    return
        if not pdf.is_file() or checksum(pdf) != source:
            raise ValueError(f"请检出与演示读本对应的 PDF：{pdf.relative_to(ROOT)}")
        with TemporaryDirectory(dir=workspace, prefix=".demo-") as temp:
            staged = Path(temp) / job_id
            bundle.extractall(staged)
            shutil.copyfile(pdf, staged / "source.pdf")
            if not partial:
                staged.rename(job_folder)
                return
            backup = Path(mkdtemp(dir=workspace, prefix=f".incomplete-{job_id}-")) / job_id
            job_folder.rename(backup)
            try:
                staged.rename(job_folder)
            except OSError:
                backup.rename(job_folder)
                raise
            print(f"已恢复演示读本。之前未完成的文件保存在 {backup}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, default=ROOT / "data/kesearch/workspace")
    workspace = parser.parse_args().workspace
    try:
        ensure_checkout()
        workspace.mkdir(exist_ok=True, parents=True)
        with (workspace / ".demo-install.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            for edition, job in READINGS.items():
                install(workspace, edition, job)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
