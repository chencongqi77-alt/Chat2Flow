"""Offline path of the upstream PageIndex Flash API. See the vendor README."""

from __future__ import annotations

from io import BytesIO
from pathlib import Path
from typing import BinaryIO

import pypdfium2 as pdfium

from ..naming import sanitize_filename
from .main import extract_toc

# Largest page-node fallback the managed pipelines accept as an index.
FLAT_TREE_MAX_NODES = 10


def _is_pdfium_password_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return "password" in msg or "security" in msg or "encrypted" in msg


def _validate_path(path: Path) -> str:
    if not path.exists():
        raise FileNotFoundError(f"PDF file not found: {path}")
    if not path.is_file():
        raise ValueError(f"PDF path is not a file: {path}")
    if not sanitize_filename(path.name).lower().endswith(".pdf"):
        raise ValueError(f"PDF file must have a .pdf extension: {path}")
    with path.open("rb") as score_value:
        if score_value.read(5) != b"%PDF-":
            raise ValueError(f"File does not look like a PDF: {path}")
    return str(path)


def _validate_stream(stream: BinaryIO) -> BinaryIO:
    try:
        pos = stream.tell()
        head = stream.read(5)
        stream.seek(pos)
    except Exception as exc:  # noqa: BLE001 - normalize stream capability errors
        raise TypeError("PDF stream must be seekable and readable") from exc
    if head != b"%PDF-":
        raise ValueError("Input stream does not look like a PDF")
    return stream


def _validate_pdf(pdf):
    if isinstance(pdf, (str, Path)):
        handle = _validate_path(Path(pdf))
        restore = None
    elif isinstance(pdf, BytesIO):
        handle = _validate_stream(pdf)
        restore = pdf.tell()
    else:
        raise TypeError("page_index_flash(pdf) expects a PDF path or io.BytesIO stream")

    doc = None
    try:
        doc = pdfium.PdfDocument(handle)
        if len(doc) == 0:
            raise ValueError("PDF contains no pages")
    except pdfium.PdfiumError as exc:
        if _is_pdfium_password_error(exc):
            raise ValueError("PDF is encrypted or password-protected") from exc
        raise ValueError(f"Could not open PDF: {exc}") from exc
    finally:
        if doc is not None:
            doc.close()
        if restore is not None:
            pdf.seek(restore)
    return pdf


def _page_nodes(page_texts: list[str]) -> list[dict]:
    """One node per page, so every page is reachable."""
    from ..utils import write_node_id
    if not any(text.strip() for text in page_texts):
        return []
    nodes = [{"title": f"Page {index}", "node_id": "", "start_index": index,
              "end_index": index} for index in range(1, len(page_texts) + 1)]
    write_node_id(nodes)
    return nodes


def _page_lines(page_texts: list[str]) -> list[list[str]]:
    return [[line_text.strip() for line_text in (page_text or "").splitlines()
             if line_text.strip()]
            for page_text in page_texts]


def _add_intros(structure: list[dict], lines: list[list[str]]) -> None:
    """The pages a parent opens with before its first child become its intro node."""
    from ..tree_optimize import add_intro_nodes
    from ..utils import write_node_id
    add_intro_nodes(structure, lines)
    write_node_id(structure)


def _add_preface(structure: list[dict], lines: list[list[str]]) -> None:
    """The pages before a hierarchy that starts late become a Preface node, as in
    standard mode. It runs onto the first section's page unless that heading opens it."""
    from ..tree_optimize import heading_at_page_start
    first = structure[0]
    opens = first["start_index"] <= len(lines) and heading_at_page_start(
        lines, first["start_index"], first["title"])
    structure.insert(0, {"title": "Preface", "start_index": 1,
                         "end_index": first["start_index"] - (1 if opens else 0)})


def page_index_flash(pdf, *, summary, optimize, use_embedded_toc=True) -> dict:
    """Extract the page-addressable tree used by Chat2Flow."""
    if summary is not False or optimize is not False:
        raise ValueError("This PageIndex distribution supports only summary=False, optimize=False")
    result = extract_toc(_validate_pdf(pdf), use_embedded_toc=use_embedded_toc)
    structure = result.get("structure", [])
    if not structure:
        # the layout yields no hierarchy; the pages themselves are the tree
        structure = _page_nodes(result.get("page_texts") or [])
        result["structure"] = structure
        result["toc_source"] = "pages" if structure else "unreadable"
    elif structure[0]["start_index"] > 1:
        _add_preface(structure, _page_lines(result.get("page_texts") or []))
    if structure:
        _add_intros(structure, _page_lines(result.get("page_texts") or []))
    if result.get("toc_source") == "pages" and len(structure) > FLAT_TREE_MAX_NODES:
        # the managed pipelines refuse a flat tree this size; skip the model passes
        result.pop("page_texts", None)
        return result
    result.pop("page_texts", None)
    if structure:
        from ..utils import strip_internal_keys
        strip_internal_keys(structure)
    return result
