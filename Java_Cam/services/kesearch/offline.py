"""Adapt a PDF text layer to the existing offline Deal_survey processing pipeline."""
from collections import Counter, defaultdict
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from deal_survey.citations import BACK_HEADING, REF_HEADING
from deal_survey.mineru_pdf import _write_json
from deal_survey.prepare import build_pack, render_reading
from deal_survey.reader import build_reader
from deal_survey.server import RequestError
from deal_survey.structure import COMMON_HEADING, pdf_outline
from pypdf import PdfReader

from ieee_references import restore_ieee_titles
from reference_sources import apply_reference_sources

NUMBERED_HEADING = re.compile(r"^(?:\d{1,2}(?:\.\d{1,2})*[.)]?\s+[A-Z\u3400-\u9fff]|第.{1,8}[章节])")
ENTRY_YEAR = re.compile(r"(?:\.\s+|\()(?:19|20)\d{2}[a-z]?\)?\.\s+\S")


def _hanging_entries(page, lines, start):
    """Split unnumbered author–year bibliographies at their printed hanging indents."""
    if not ENTRY_YEAR.search(" ".join(lines[start:])):
        return {}
    positions = []

    def visit(text, cm, tm, _font, _size):
        if text.strip():
            x = tm[4] * cm[0] + tm[5] * cm[2] + cm[4]
            y = tm[4] * cm[1] + tm[5] * cm[3] + cm[5]
            if not positions or abs(positions[-1][1] - y) > .15:
                positions.append((round(x), y))

    page.extract_text(visitor_text=visit)
    # Apply coordinates only when they correspond one-to-one to the original
    # extracted baselines. Multi-column PDFs may have a different reading order.
    offsets = [i for i, text in enumerate(lines) if text.strip()]
    if len(positions) != len(offsets):
        return {}
    left = {i: x for i, (x, _) in zip(offsets, positions) if i >= start}
    counts = Counter(left.values())
    margins = [x for x, count in counts.items() if count >= 2 and
               any(counts.get(x + indent, 0) >= 2 for indent in range(5, 19))]
    starts = [i for i, x in left.items() if any(abs(x-margin) <= 1 for margin in margins)]
    entries = {}
    for begin, end in zip(starts, [*starts[1:], len(lines)]):
        # Some PDFs print a page number below the last reference.
        while end > begin and (not lines[end-1].strip() or lines[end-1].strip().isdecimal()):
            end -= 1
        raw = " ".join(" ".join(lines[begin:end]).split())
        if raw and raw[0].isupper() and len(ENTRY_YEAR.findall(raw)) == 1:
            entries[begin] = (end, raw)
    # A table can share the same margins. Require every group to have the
    # author/year boundary before replacing a page's normal text segmentation.
    if len(entries) < 2 or len(entries) != len(starts):
        return {}
    if any(lines[i].strip() and not lines[i].strip().isdecimal() for i in range(start, starts[0])):
        return {}
    return entries


def write_extracted_archive(pdf, reader, archive, title):
    """Turn the local text layer into input blocks for Deal_survey's existing reader."""
    _, bookmarks, _ = pdf_outline(pdf)
    by_page = defaultdict(list)
    for level, heading, physical in bookmarks:
        by_page[physical].append((level, heading.strip()))
    pages = []
    any_heading = False
    characters = 0
    in_references = False
    for page_no, page in enumerate(reader.pages, 1):
        lines = (page.extract_text() or "").replace("\x00", "").splitlines()
        characters += sum(len(line) for line in lines)
        if characters > 2_000_000:
            raise ValueError("PDF 文本层过大")
        page_blocks, paragraph = [], []
        headings = {name.casefold(): level for level, name in by_page[page_no]}
        def flush():
            if paragraph:
                page_blocks.append({"type": "text", "text": "\n".join(paragraph), "page_idx": page_no - 1})
                paragraph.clear()
        ref_heading = next((i for i, line in enumerate(lines) if REF_HEADING.fullmatch(line.strip())), None)
        entries = {}
        if ref_heading is not None or in_references:
            entries = _hanging_entries(page, lines, ref_heading + 1 if ref_heading is not None else 0)
        in_references = bool(entries) or ref_heading is not None
        skip_until = 0
        for i, line in enumerate(lines):
            if i < skip_until:
                continue
            if i in entries:
                flush()
                skip_until, entry = entries[i]
                page_blocks.append({"type": "ref_text", "text": entry, "page_idx": page_no - 1})
                continue
            line = line.strip()
            if not line:
                flush()
                continue
            level = headings.get(line.casefold())
            if not level and len(line) <= 110 and (REF_HEADING.fullmatch(line) or
                    BACK_HEADING.fullmatch(line) or COMMON_HEADING.fullmatch(line) or
                    (NUMBERED_HEADING.match(line) and not line.endswith((".", "。")))):
                level = 1
            if level:
                flush()
                page_blocks.append({"type": "heading", "text": line, "text_level": level, "page_idx": page_no - 1})
                any_heading = True
            else:
                paragraph.append(line)
        flush()
        pages.append(page_blocks)
    # Reserve the document heading so the first physical page or an unbookmarked
    # chapter does not accidentally become the title of the whole paper.
    blocks = [{"type": "title", "text": title, "text_level": 1, "page_idx": 0}]
    for page_index, page_blocks in enumerate(pages):
        if not any_heading:
            blocks.append({"type": "heading", "text": f"第 {page_index + 1} 页",
                           "text_level": 1, "page_idx": page_index})
        blocks.extend(page_blocks)
    markdown = "\n\n".join(("#" * block.get("text_level", 1) + " " if block["type"] == "heading" else "")
                                + block["text"] for block in blocks)
    with ZipFile(archive, "w") as bundle:
        bundle.write(pdf, "source_origin.pdf")
        bundle.writestr("content_list.json", json.dumps(blocks, ensure_ascii=False))
    return markdown, characters


def process_document(folder, progress):
    pdf = folder / "source.pdf"
    progress("mineru", "正在本地读取 PDF 文本层")
    with TemporaryDirectory(dir=folder) as work:
        archive = Path(work) / "extracted.zip"
        try:
            with pdf.open("rb") as source:
                reader = PdfReader(source)
                if reader.is_encrypted or not len(reader.pages):
                    raise ValueError
                if len(reader.pages) > 200:
                    raise RequestError(413, "当前整篇上传支持最多 200 页")
                job = json.loads((folder / "job.json").read_text(encoding="utf-8"))
                title = ((job.get("title") if job.get("paper_id") else None)
                         or (reader.metadata.title if reader.metadata else None) or Path(job["filename"]).stem)
                markdown, characters = write_extracted_archive(pdf, reader, archive, title)
        except RequestError:
            raise
        except Exception as exc:
            raise ValueError("无法读取输入 PDF 的页数") from exc
        progress("structure", "正在恢复章节并匹配正文引用")
        pack = build_pack(pdf, archive)
        pack["title"] = title
        reading = build_reader(pack, archive, folder / "assets", asset_url_prefix=f"/api/jobs/{folder.name}/assets",
                               summarize=False, resolve_links=False)
        restore_ieee_titles(reading)
        apply_reference_sources(reading)
        reading["summary"]["warning"] = ("当前使用 PDF 文本层离线阅读，多栏排版和图表请查看原 PDF。"
                                         if characters else "原件没有可读取的文本层，扫描页请查看原 PDF。")
        output = folder / "reading"
        output.mkdir(exist_ok=True)
        _write_json(output / "survey.json", pack)
        (output / "reading.md").write_text(render_reading(pack), encoding="utf-8")
        (folder / "cloud").mkdir(exist_ok=True)
        (folder / "cloud/full.md").write_text(markdown, encoding="utf-8")
        _write_json(folder / "reader.json", reading)
        return reading["title"]
