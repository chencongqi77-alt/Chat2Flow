"""Link the PDF's physical paragraphs to the reader's existing citation matches."""
from functools import lru_cache
import json
from zipfile import ZipFile

from deal_survey.server import RequestError

from exploration import file_digest
from reference_sources import resolved_reference_catalogue


def reading_citations(folder):
    paths = [folder / name for name in ("reader.json", "source.pdf", "reading/survey.json", "cloud/result.zip")]
    signatures = tuple((s.st_ino, s.st_ctime_ns, s.st_size) if p.is_file() and (s := p.stat()) else None for p in paths)
    return _reading_citations(folder, signatures)


def _paragraph_boxes(folder, sections, signatures):
    if not signatures[2]:
        return []
    source = json.loads((folder / "reading/survey.json").read_text()).get("source", {})
    pdf_hash = source.get("source_sha256")
    if pdf_hash and (not signatures[1] or file_digest(folder / "source.pdf") != pdf_hash):
        raise RequestError(409, "精读包与当前 PDF 版本不一致，请重新解析。")
    archive = folder / "cloud/result.zip"
    member = source.get("content_list_member")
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
