"""Link the PDF's physical paragraphs to the reader's existing citation matches."""
from collections import defaultdict
from contextlib import closing
from functools import lru_cache
import json
from zipfile import ZipFile

import pypdfium2 as pdfium
from deal_survey.server import RequestError

from architecture_figures import find_boxes, pdfium_lock, unite

from exploration import file_digest
from reference_sources import resolved_reference_catalogue


def reading_citations(folder):
    paths = [folder / name for name in ("reader.json", "source.pdf", "reading/survey.json", "cloud/result.zip", "job.json")]
    signatures = tuple((s.st_ino, s.st_ctime_ns, s.st_size) if p.is_file() and (s := p.stat()) else None for p in paths)
    return _reading_citations(folder, signatures)


def _local_section_boxes(pdf, sections):
    # A page number alone cannot select a chapter when one ends and another starts on the same page.
    by_page = defaultdict(list)
    for section in sections:
        for block in section.get("blocks", []):
            if (block.get("type") == "text" and type(block.get("page")) is int
                    and type(block.get("block_index")) is int and block.get("text")):
                by_page[block["page"]].append((section["id"], block))
    boxes = []
    with pdfium_lock, pdfium.PdfDocument(str(pdf)) as document:
        for number, blocks in by_page.items():
            if len({section for section, _ in blocks}) < 2 or not 1 <= number <= len(document):
                continue
            with closing(document[number-1]) as page, closing(page.get_textpage()) as text:
                if page.get_rotation():
                    continue
                left, bottom, right, top = page.get_bbox()
                for section, block in blocks:
                    lines = []
                    for line in block["text"].splitlines():
                        if not 8 <= len(line.strip()) < 256:
                            continue
                        matches = list(find_boxes(text, line.strip(), limit=2))
                        if len(matches) == 1:
                            lines.append(matches[0])
                    # Avoid spanning columns, for which a single bounding box would include unrelated text.
                    if not lines or max(line[0] for line in lines) >= min(line[2] for line in lines):
                        continue
                    x, y, X, Y = unite(lines)
                    if left <= x < X <= right and bottom <= y < Y <= top:
                        bounds = [(x-left)/(right-left), (top-Y)/(top-bottom),
                                  (X-left)/(right-left), (top-y)/(top-bottom)]
                        boxes.append({"sectionId": section, "blockIndex": block["block_index"],
                                      "page": number, "box": [round(v*1000) for v in bounds]})
    return boxes


def _paragraph_boxes(folder, sections, signatures):
    if not signatures[2]:
        return []
    source = json.loads((folder / "reading/survey.json").read_text()).get("source", {})
    pdf_hash = source.get("source_sha256")
    if pdf_hash and (not signatures[1] or file_digest(folder / "source.pdf") != pdf_hash):
        raise RequestError(409, "精读包与当前 PDF 版本不一致，请重新解析。")
    archive = folder / "cloud/result.zip"
    member = source.get("content_list_member")
    if pdf_hash and not signatures[3] and signatures[4]:
        job = json.loads((folder / "job.json").read_bytes())
        if job.get("parser") == "local":
            try:
                return _local_section_boxes(folder / "source.pdf", sections)
            except pdfium.PdfiumError:
                # Keep section citations available when the native reader cannot measure the text layer.
                return []
    if not (pdf_hash and signatures[3] and member and source.get("zip_sha256") == file_digest(archive)):
        return []
    with ZipFile(archive) as bundle:
        raw_blocks = json.loads(bundle.read(member).decode("utf-8-sig"))
    if not isinstance(raw_blocks, list):
        return []
    boxes = []
    seen = set()
    for section in sections:
        for block in section.get("blocks", []):
            index = block.get("block_index")
            if block.get("type") != "text" or type(index) is not int or index in seen or not 0 <= index < len(raw_blocks):
                continue
            raw = raw_blocks[index]
            if not isinstance(raw, dict) or type(raw.get("page_idx")) is not int or raw["page_idx"] + 1 != block.get("page"):
                continue
            # Lists, tables and figures can combine several independent paragraphs
            # under one bounding box. Keep their citations at section/quote level.
            if raw.get("type") in {"list", "table", "image", "chart"}:
                continue
            box = raw.get("bbox")
            if not (isinstance(box, list) and len(box) == 4
                    and all(type(v) in (float, int) and 0 <= v <= 1000 for v in box)
                    and box[0] < box[2] and box[1] < box[3]):
                continue
            seen.add(index)
            boxes.append({"sectionId": section["id"], "blockIndex": index, "page": block["page"], "box": box})
    return boxes


@lru_cache(maxsize=6)
def _reading_citations(folder, signatures):
    reader = json.loads((folder / "reader.json").read_text())
    sections = reader.get("sections", [])
    references = {}
    for rid, ref in resolved_reference_catalogue(reader).items():
        url = ref.get("url") or ""
        references[rid] = {"title": ref.get("title") or ref.get("entry") or rid,
                           "number": ref.get("number"), "linkKind": ref.get("link_kind"),
                           "url": url if url.startswith(("https://", "http://")) else None,
                           "alternateUrls": [u for u in ref.get("alternate_urls") or []
                                             if isinstance(u, str) and u.startswith(("https://", "http://"))]}
    cited = {}
    for section in sections:
        rows = []
        for ref in section.get("references", []):
            quotes = [{"text": q["text"], "page": q.get("page"), "blockIndex": q.get("block_index"),
                       **({"source": q["source"]} if q.get("source") else {})}
                      for q in ref.get("quotes", []) if q.get("text")]
            rows.append({"id": ref["id"], "quotes": quotes})
        cited[section["id"]] = rows
    return {"references": references, "sections": cited, "blocks": _paragraph_boxes(folder, sections, signatures)}
