#!/usr/bin/env python3
"""Check Chat2Flow's local public catalogue PDFs without network or user-workspace access."""

import argparse
import csv
import hashlib
import json
import os
from pathlib import Path
import stat
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[1]
LIBRARY = ROOT / "data/SurveyLibrary"
BASE_PDFS = LIBRARY / "papers"
SUPPLEMENT_PDFS = ROOT / "data/public-survey-pdfs"
CATALOG = ROOT / "backend/src/main/resources/catalog"
SOURCES = (
    (LIBRARY / "index.json", BASE_PDFS),
    (CATALOG / "surveys-2026.json", SUPPLEMENT_PDFS),
    (CATALOG / "surveys-2026-batch2.json", SUPPLEMENT_PDFS),
)
MAX_PDF_BYTES = 200 * 1024 * 1024


def relative(path):
    return path.relative_to(ROOT).as_posix()


def check_public_path(path):
    current = ROOT
    for part in path.relative_to(ROOT).parts:
        current /= part
        if current.is_symlink():
            raise ValueError(f"{relative(current)} is a symbolic link")


def pdf_path(directory, paper_id, pdf):
    if not isinstance(pdf, str):
        raise ValueError("expected a PDF source")
    if directory == BASE_PDFS:
        prefix, sep, filename = pdf.partition("/")
        if prefix != "papers" or not sep or "/" in filename or "\\" in filename or \
                not filename.isprintable() or not filename.lower().endswith(".pdf"):
            raise ValueError("expected a single PDF filename under papers/")
        return directory / filename
    url = urlsplit(pdf)
    if url.scheme != "https" or not url.hostname or url.username or url.password or url.fragment:
        raise ValueError("expected a public HTTPS PDF source")
    # Same name as catalog_jobs.copy_cached_supplement_pdf.
    return directory / (hashlib.sha256(paper_id.encode("utf-8")).hexdigest() + ".pdf")


def load_catalog(report):
    seen = {}
    routes = {}
    by_path = {}
    for source, directory in SOURCES:
        check_public_path(source)
        data = json.loads(source.read_text(encoding="utf-8"))
        entries = data if directory == BASE_PDFS else data["papers"]
        if not isinstance(entries, list):
            raise ValueError(f"{relative(source)} does not contain an array of papers")
        for position, row in enumerate(entries, 1):
            paper_id = row.get("id") if isinstance(row, dict) else None
            if not isinstance(paper_id, str) or not paper_id.strip():
                report["metadata_errors"].append({"source": relative(source), "row": position, "error": "missing paper ID"})
                continue
            if paper_id in seen:
                report["duplicate_ids"].append({"id": paper_id, "first": seen[paper_id], "second": relative(source)})
                continue
            seen[paper_id] = relative(source)
            pdf = row.get("pdf")
            if directory == SUPPLEMENT_PDFS and row.get("access") == "source_only" and not pdf:
                report["source_only"].append({"id": paper_id, "url": row.get("url")})
                continue
            try:
                path = pdf_path(directory, paper_id, pdf)
            except ValueError as error:
                report["metadata_errors"].append({"id": paper_id, "source": relative(source), "error": str(error)})
                continue
            if path in by_path:
                report["metadata_errors"].append({"id": paper_id, "path": relative(path),
                                                  "error": f"also assigned to {by_path[path]}"})
            by_path[path] = paper_id
            routes[paper_id] = path, pdf
    return routes, len(seen)


def inspect_pdf(path):
    check_public_path(path)
    if not path.is_file():
        if not path.exists():
            raise FileNotFoundError
        raise ValueError("not a regular file")
    with path.open("rb") as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("not a regular file")
        if not 5 < info.st_size <= MAX_PDF_BYTES:
            raise ValueError("size outside the worker limit of 200 MiB")
        if file.read(5) != b"%PDF-":
            raise ValueError("invalid PDF header")
        file.seek(max(0, info.st_size - 16 * 1024))
        if not file.read().rstrip(b"\x00\t\n\r\f ").endswith(b"%%EOF"):
            raise ValueError("missing PDF end marker")
    return info.st_size


def actual_pdf_files(directory):
    check_public_path(directory)
    if not directory.exists():
        return set()
    return {file for file in directory.iterdir() if file.suffix.lower() == ".pdf"}


def file_hash(path):
    check_public_path(path)
    checksum = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            checksum.update(chunk)
    return checksum.hexdigest()


def audit_manifest(manifest, routes, sizes, report):
    seen = set()
    with manifest.open(encoding="utf-8", newline="") as file:
        rows = csv.DictReader(file, delimiter="\t")
        expected_fields = {"id", "recorded_url", "path", "size", "sha256", "status"}
        if not expected_fields.issubset(rows.fieldnames or ()):
            raise ValueError("supplement manifest is missing required TSV columns")
        for row in rows:
            paper_id = row["id"]
            path, url = routes.get(paper_id, (None, None))
            problems = []
            if paper_id in seen:
                problems.append("duplicate manifest ID")
            seen.add(paper_id)
            if path is None or path.parent != SUPPLEMENT_PDFS:
                problems.append("ID does not identify a downloadable supplement")
            elif paper_id in sizes:
                if row["status"] != "ok" or row["recorded_url"] != url or Path(row["path"]).name != path.name:
                    problems.append("status, recorded URL or filename differs")
                if row["size"] != str(sizes[paper_id]) or row["sha256"] != file_hash(path):
                    problems.append("size or SHA-256 differs")
            else:
                problems.append("local PDF did not pass inspection")
            if problems:
                report["manifest_errors"].append({"id": paper_id, "errors": problems})
    expected = {paper_id for paper_id, (path, _) in routes.items() if path.parent == SUPPLEMENT_PDFS}
    for paper_id in sorted(expected - seen):
        report["manifest_errors"].append({"id": paper_id, "errors": ["missing manifest entry"]})
    report["manifest_entries"] = len(seen)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--supplement-manifest", type=Path, help="Also compare the listed supplements with this local TSV")
    args = parser.parse_args()
    report = {key: [] for key in ("source_only", "duplicate_ids", "metadata_errors", "missing_pdfs",
                                  "bad_pdfs", "orphan_pdfs", "manifest_errors")}
    sizes = {}
    try:
        routes, records = load_catalog(report)
        expected = {path for path, _ in routes.values()}
        for paper_id, (path, _) in routes.items():
            label = {"id": paper_id, "path": relative(path)}
            try:
                sizes[paper_id] = inspect_pdf(path)
            except FileNotFoundError:
                report["missing_pdfs"].append(label)
            except (OSError, ValueError) as error:
                report["bad_pdfs"].append({**label, "error": str(error)})
        actual = actual_pdf_files(BASE_PDFS) | actual_pdf_files(SUPPLEMENT_PDFS)
        report["orphan_pdfs"] = sorted(relative(path) for path in actual - expected)
        report["counts"] = {"records": records, "baseline_pdfs": sum(path.parent == BASE_PDFS for path in expected),
                            "supplement_pdfs": sum(path.parent == SUPPLEMENT_PDFS for path in expected),
                            "valid_pdfs": len(sizes), "source_only": len(report["source_only"]),
                            "bytes": sum(sizes.values())}
        if args.supplement_manifest:
            audit_manifest(args.supplement_manifest, routes, sizes, report)
    except (OSError, ValueError, KeyError, TypeError) as error:
        report["metadata_errors"].append({"error": str(error)})
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return int(any(report[key] for key in ("duplicate_ids", "metadata_errors", "missing_pdfs",
                                           "bad_pdfs", "orphan_pdfs", "manifest_errors")))


if __name__ == "__main__":
    raise SystemExit(main())
