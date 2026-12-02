#!/usr/bin/env python3
"""Check Chat2Flow's local public catalogue PDFs without network or user-workspace access."""

import argparse
import csv
import hashlib
import json
import os
from pathlib import Path
import stat


ROOT = Path(__file__).resolve().parents[1]
LIBRARY = ROOT / "data/SurveyLibrary"
INDEX = LIBRARY / "index.json"
PAPERS = LIBRARY / "papers"
MANIFEST = LIBRARY / "manifest.tsv"
MAX_PDF_BYTES = 200 * 1024 * 1024


def relative(path):
    return path.relative_to(ROOT).as_posix()


def check_public_path(path):
    current = ROOT
    for part in path.relative_to(ROOT).parts:
        current /= part
        if current.is_symlink():
            raise ValueError(f"{relative(current)} is a symbolic link")


def pdf_path(pdf):
    if not isinstance(pdf, str):
        raise ValueError("expected a local PDF path or an empty string")
    prefix, sep, filename = pdf.partition("/")
    if prefix != "papers" or not sep or "/" in filename or "\\" in filename or \
            not filename.isprintable() or not filename.lower().endswith(".pdf"):
        raise ValueError("expected a single PDF filename under papers/")
    return PAPERS / filename


def load_catalog(report):
    check_public_path(INDEX)
    entries = json.loads(INDEX.read_text(encoding="utf-8"))
    if not isinstance(entries, list):
        raise ValueError(f"{relative(INDEX)} does not contain an array of papers")
    seen = {}
    routes = {}
    by_path = {}
    for position, row in enumerate(entries, 1):
        paper_id = row.get("id") if isinstance(row, dict) else None
        if not isinstance(paper_id, str) or not paper_id.strip():
            report["metadata_errors"].append({"row": position, "error": "missing paper ID"})
            continue
        if paper_id in seen:
            report["duplicate_ids"].append({"id": paper_id, "first_row": seen[paper_id], "second_row": position})
            continue
        seen[paper_id] = position
        pdf = row.get("pdf")
        if pdf == "":
            report["source_only"].append({"id": paper_id, "url": row.get("url")})
            continue
        try:
            path = pdf_path(pdf)
        except ValueError as error:
            report["metadata_errors"].append({"id": paper_id, "error": str(error)})
            continue
        if path in by_path:
            report["metadata_errors"].append({"id": paper_id, "path": relative(path),
                                              "error": f"also assigned to {by_path[path]}"})
        by_path[path] = paper_id
        routes[paper_id] = path
    return routes, len(entries)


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
        checksum = hashlib.sha256()
        file.seek(0)
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            checksum.update(chunk)
    return info.st_size, checksum.hexdigest()


def actual_pdf_files(directory):
    check_public_path(directory)
    if not directory.exists():
        return set()
    return {file for file in directory.iterdir() if file.suffix.lower() == ".pdf"}


def audit_manifest(routes, files, report):
    check_public_path(MANIFEST)
    seen = set()
    with MANIFEST.open(encoding="utf-8", newline="") as file:
        rows = csv.DictReader(file, delimiter="\t")
        expected_fields = {"id", "path", "size", "sha256"}
        if not expected_fields.issubset(rows.fieldnames or ()):
            raise ValueError(f"{relative(MANIFEST)} is missing required TSV columns")
        for row in rows:
            paper_id = row["id"]
            path = routes.get(paper_id)
            problems = []
            if paper_id in seen:
                problems.append("duplicate manifest ID")
            seen.add(paper_id)
            if path is None:
                problems.append("ID does not identify an indexed PDF")
            else:
                if row["path"] != path.relative_to(LIBRARY).as_posix():
                    problems.append("path differs from the index")
                details = files.get(paper_id)
                if details is not None and (row["size"] != str(details[0]) or row["sha256"] != details[1]):
                    problems.append("size or SHA-256 differs")
            if problems:
                report["manifest_errors"].append({"id": paper_id, "errors": problems})
    for paper_id in sorted(routes.keys() - seen):
        report["manifest_errors"].append({"id": paper_id, "errors": ["missing manifest entry"]})
    report["manifest_entries"] = len(seen)


def main():
    argparse.ArgumentParser(description=__doc__).parse_args()
    report = {key: [] for key in ("source_only", "duplicate_ids", "metadata_errors", "missing_pdfs",
                                  "bad_pdfs", "orphan_pdfs", "manifest_errors")}
    files = {}
    try:
        routes, records = load_catalog(report)
        expected = set(routes.values())
        for paper_id, path in routes.items():
            label = {"id": paper_id, "path": relative(path)}
            try:
                files[paper_id] = inspect_pdf(path)
            except FileNotFoundError:
                report["missing_pdfs"].append(label)
            except (OSError, ValueError) as error:
                report["bad_pdfs"].append({**label, "error": str(error)})
        actual = actual_pdf_files(PAPERS)
        report["orphan_pdfs"] = sorted(relative(path) for path in actual - expected)
        report["counts"] = {"records": records, "expected_pdfs": len(expected), "valid_pdfs": len(files),
                            "source_only": len(report["source_only"]),
                            "bytes": sum(size for size, _ in files.values())}
        audit_manifest(routes, files, report)
    except (OSError, ValueError, KeyError, TypeError) as error:
        report["metadata_errors"].append({"error": str(error)})
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return int(any(report[key] for key in ("duplicate_ids", "metadata_errors", "missing_pdfs",
                                           "bad_pdfs", "orphan_pdfs", "manifest_errors")))


if __name__ == "__main__":
    raise SystemExit(main())
