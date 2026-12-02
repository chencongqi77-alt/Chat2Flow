"""Recover printed taxonomy labels, edges and examples from survey diagrams."""
from collections import Counter, defaultdict
from functools import lru_cache
from hashlib import sha256
import json
import re
import unicodedata
from zipfile import ZipFile

from deal_survey.citation_identity import title_identity_key
from deal_survey.citations import _author_info, _author_calls, _key as author_key
from deal_survey.reader import reference_catalogue
from pypdf import PdfReader
from pypdf.errors import PyPdfError

from exploration import file_digest
from reference_metadata import unique_printed_numbers
from survey_vector import vector_cells


@lru_cache(maxsize=4)
def _image_bounds(folder, signatures):
    source = json.loads((folder / "reading/survey.json").read_text()).get("source", {})
    archive = folder / "cloud/result.zip"
    if (not source.get("content_list_member") or source.get("source_sha256") != file_digest(folder / "source.pdf")
            or source.get("zip_sha256") != file_digest(archive)):
        return {}
    with ZipFile(archive) as bundle:
        blocks = json.loads(bundle.read(source["content_list_member"]))
    return {(i, b["page_idx"] + 1): b["bbox"] for i, b in enumerate(blocks)
            if b.get("type") in ("image", "chart") and type(b.get("page_idx")) is int
            and isinstance(b.get("bbox"), list) and len(b["bbox"]) == 4}


def _lines(page, bbox):
    # MinerU coordinates are normalized to the upright page, measured from the top.
    if page.rotation or page.cropbox != page.mediabox:
        return [], None
    box = page.mediabox
    lines, vertical = [], []
    def visit(text, cm, tm, font, size):
        a, b, c, d, e, f = cm
        x = tm[4] * a + tm[5] * c + e
        y = tm[4] * b + tm[5] * d + f
        horizontal = tm[0] * a + tm[1] * c
        tilt = tm[0] * b + tm[1] * d
        nx = (x - float(box.left)) * 1000 / float(box.width)
        ny = (float(box.top) - y) * 1000 / float(box.height)
        label = text.strip()
        if not (bbox[0] <= nx <= bbox[2] and bbox[1] <= ny <= bbox[3]
                and label and label.lower() not in ("e.g.", "e.g.,") and "\n" not in label and len(label) < 350):
            return
        if horizontal > 0 and abs(tilt) < horizontal * .02:
            lines.append((round(x), y, size * horizontal, label))
        elif abs(tilt) > 0 and abs(horizontal) < abs(tilt) * .02:
            vertical.append((x, label))
    page.extract_text(visitor_text=visit)
    # In a horizontal taxonomy a single vertical text cell left of all branches
    # is the author's root. Ignore ambiguous rotations and labels inside the tree.
    root = None
    if lines and len(vertical) == 1 and vertical[0][0] < min(line[0] for line in lines):
        root = vertical[0][1]
    return lines, root


_MARKER = re.compile(r"\[(\d+(?:\s*[,，]\s*\d+)*)\]")


def _column_tree(lines, figure, reader):
    # A supported diagram prints each parent before its subtree, on aligned columns.
    # The last column must pair numbered studies with individual leaves on the same row.
    counts = Counter(line[0] for line in lines)
    columns = sorted(x for x, n in counts.items() if n >= 2)
    if not 3 <= len(columns) <= 7 or any(b - a < 12 for a, b in zip(columns, columns[1:])):
        return []
    cells = []
    for x, y, size, label in lines:
        if x not in columns:
            continue
        level = columns.index(x)
        if cells and cells[-1]["level"] == level and 0 < cells[-1]["bottom"] - y <= size * 1.55:
            cells[-1]["text"] += " " + label
            cells[-1]["bottom"] = y
        else:
            cells.append({"level": level, "y": y, "bottom": y, "text": label, "size": size})
    by_number = unique_printed_numbers(reference_catalogue(reader))
    nodes, ancestors, children = [], [], defaultdict(list)
    paired = set()
    for cell in cells:
        depth, label = cell["level"], cell["text"]
        if depth > len(ancestors):
            return []
        del ancestors[depth:]
        middle = (cell["y"] + cell["bottom"]) / 2
        parent = ancestors[-1] if ancestors else None
        if depth == len(columns) - 1:
            if (parent is None or parent["id"] in paired or not _MARKER.search(label)
                    or abs(middle - parent["y"]) > cell["size"]):
                return []
            paired.add(parent["id"])
            evidence = {**figure, "text": parent["label"] + " · " + label}
            numbers = [n for marker in _MARKER.findall(label) for n in re.findall(r"\d+", marker)]
            parent["papers"] = [{"referenceId": by_number[n], "evidence": evidence}
                                for n in dict.fromkeys(numbers) if n in by_number]
            continue
        if _MARKER.search(label) or len(label) > 140:
            return []
        key = f"{figure['blockIndex']}/{parent['id'] if parent else ''}/{label}"
        node = {"id": "fig-" + sha256(key.encode()).hexdigest()[:14],
                "parentId": parent["id"] if parent else None, "label": label,
                "origin": "author", "relation": "作者图示分类", "papers": [],
                "evidence": [{**figure, "text": label}], "y": middle}
        siblings = children[node["parentId"]]
        if siblings and middle >= siblings[-1]["y"]:
            return []
        nodes.append(node)
        siblings.append(node)
        ancestors.append(node)
    # Reject layouts where reading order assigns a parent to the wrong vertical span.
    for node in nodes:
        group = children.get(node["id"], [])
        if group and not group[-1]["y"] - 3 <= node["y"] <= group[0]["y"] + 3:
            return []
        if not group and node["id"] not in paired:
            return []
    for node in nodes:
        del node["y"]
    return nodes


def _figure_text(folder, figure):
    paths = [folder / name for name in ("source.pdf", "cloud/result.zip", "reading/survey.json")]
    if figure["kind"] != "figure" or not all(p.is_file() for p in paths):
        return [], None
    signatures = tuple((p.stat().st_size, p.stat().st_mtime_ns) for p in paths)
    return _read_figure_text(folder, signatures, figure["blockIndex"], figure["page"])


@lru_cache(maxsize=8)
def _read_figure_text(folder, signatures, block_index, page):
    bounds = _image_bounds(folder, signatures).get((block_index, page))
    if not bounds:
        return [], None
    try:
        with (folder / "source.pdf").open("rb") as stream:
            return _lines(PdfReader(stream).pages[page - 1], bounds)
    except (PyPdfError, ValueError, IndexError, TypeError, KeyError):
        return [], None


def read_figure_tree(folder, figure, reader):
    lines, _ = _figure_text(folder, figure)
    return _column_tree(lines, figure, reader)


def read_figure_root(folder, figure):
    _, root = _figure_text(folder, figure)
    return root


_CAPTION = re.compile(r"(?im)^\s*(?:fig(?:ure)?\.?|图)\s*(\d+)\s*[:.：]\s*")
_SECTION = re.compile(r"(?m)^([^\n§]{1,140}?)\s*§\s*(\d+(?:\.\d+)*)")
_CITATION = re.compile(r"\((?:[^()\n]{1,90}?[, ]\s*(?:19|20)\d{2}[a-z]?)\)")


@lru_cache(maxsize=12)
def _page_text(path, size, mtime, page):
    try:
        with path.open("rb") as file:
            return PdfReader(file).pages[page - 1].extract_text() or ""
    except (PyPdfError, ValueError, IndexError, TypeError, KeyError):
        return ""


def caption_key(figure):
    match = _CAPTION.match(figure["text"])
    return (figure["page"], match[1]) if match else None


ORGANIZATION = re.compile(
    r"\b(?:paper|survey|article|manuscript)\s+(?:organi[sz]ation|outline|roadmap)\b|"
    r"\b(?:organi[sz]ation|outline|roadmap)\s+of\s+(?:this|the|our)\s+(?:paper|survey|article|manuscript)\b|"
    r"(?:论文|综述|本文)的?(?:章节安排|组织结构|篇章结构)", re.I)


def organization_sections(folder, figure, headings):
    """Match numbered PDF cells before the figure caption to actual body headings."""
    caption = _CAPTION.match(figure["text"])
    pdf = folder / "source.pdf"
    if not caption or not ORGANIZATION.search(figure["text"]) or not pdf.is_file():
        return set()
    stat = pdf.stat()
    page = _page_text(pdf, stat.st_size, stat.st_mtime_ns, figure["page"])
    hits = [m for m in _CAPTION.finditer(page) if m[1] == caption[1]]
    if len(hits) != 1:
        return set()

    def compact(value):
        value = unicodedata.normalize("NFKC", value).casefold()
        return re.sub(r"[^\w.]", "", value)

    prefix = compact(page[:hits[0].start()][-16000:])
    matches = []
    for number, label in headings:
        pattern = r"(?<![\d.])" + re.escape(number) + r"\.?" + re.escape(compact(label))
        for match in re.finditer(pattern, prefix):
            matches.append((match.start(), match.end(), (number, label)))
    # The text layer of an embedded diagram can concatenate consecutive cells.
    # Take only a run of numbered labels abutting the caption: prose elsewhere
    # on this physical page does not establish membership in the figure.
    cursor = len(prefix)
    visible = set()
    for start, end, item in sorted(matches, reverse=True):
        if end > cursor:
            continue
        if prefix[end:cursor].strip("."):
            break
        visible.add(item)
        cursor = start
    numbers = {number for number, _ in visible}
    if len({n.split(".")[0] for n in numbers}) < 2 or not any(n.rpartition(".")[0] in numbers for n in numbers):
        return set()
    return visible


def text_captions(reader):
    """Keep the real block/page anchor when the local PDF reader only yielded a text layer."""
    for section in reader.get("sections", []):
        for block in section.get("blocks", []):
            text = block.get("text") or ""
            if block.get("type") != "text" or not isinstance(text, str):
                continue
            for hit in _CAPTION.finditer(text):
                if type(block.get("page")) is not int or type(block.get("block_index")) is not int:
                    continue
                description = " ".join(text[hit.end():hit.end() + 700].split())
                description = re.split(r"(?<=\w)\.\s+(?=[A-Z])", description, maxsplit=1)[0]
                caption = f"{hit[0].strip()} {description}"
                if re.search(r"taxonom|classification|categorization|分类", caption[:120], re.I) or ORGANIZATION.search(caption):
                    yield {"sectionId": section["id"], "blockIndex": block["block_index"],
                           "page": block["page"], "kind": "figure", "text": caption}


def _restore_wrap(label, source):
    # TeX can place two baselines in one PDF text object. Restore a missing
    # space only when the adjoining words occur separately in the source.
    for before, after in re.findall(r"(?=\b([^\W_]+)\s+([^\W_]+)\b)", source):
        label = re.sub(r"\b" + re.escape(before + after) + r"\b", lambda m: m[0][:len(before)] + " " + m[0][len(before):],
                       label, flags=re.I)
    return label


def _author_index(refs):
    by_author = defaultdict(list)
    for rid, ref in refs.items():
        surname, year, words, _ = _author_info(ref.get("entry") or "")
        if surname and year:
            by_author[surname, year].append((rid, words))
    return by_author


def _printed_reference(marker, by_author, refs):
    parsed = list(_author_calls(marker))
    if len(parsed) != 1:
        return None
    call = parsed[0][2]
    ids = by_author.get((author_key(call["author"]), call["years"]), [])
    coauthor = author_key(call["coauthor"] or "")
    ids = [rid for rid, words in ids if not coauthor or coauthor in words]
    if len(ids) == 1:
        return ids[0]
    # A bibliography may print the same paper twice. Never choose between
    # different titles on the strength of a shared first author and year.
    titles = {title_identity_key(refs[rid].get("title") or "") for rid in ids}
    if ids and len(titles) == 1 and all(titles):
        return ids[0]
    return None


def _record_example(papers, evidence, method, citation, ids):
    quote = {**evidence[0], "text": f"{method} {citation}".strip()}
    if not ids or None in ids:
        if quote not in evidence:
            evidence.append(quote)
    for rid in filter(None, ids):
        if rid not in papers:
            papers[rid] = {"referenceId": rid, "evidence": dict(quote), "origin": "figure"}
        paper = papers[rid]
        if method and method not in paper.get("methodLabel", "").split(" / "):
            paper["methodLabel"] = " / ".join(filter(None, [paper.get("methodLabel"), method]))
            if quote["text"] != paper["evidence"]["text"]:
                paper["evidence"]["text"] += " · " + quote["text"]


def _method_papers(text, evidence, by_author, refs):
    papers = {}
    start = 0
    for marker in _CITATION.finditer(text):
        method = " ".join(text[start:marker.start()].split()).strip(" ,;")
        start = marker.end()
        if not 1 <= len(method) <= 160 or "§" in method:
            return None
        rid = _printed_reference(marker[0], by_author, refs)
        _record_example(papers, evidence, method, marker[0], [rid])
    return None if text[start:].strip() else list(papers.values())


def _box_examples(text):
    """Keep each method with its printed marker, including narrative author/year citations."""
    examples = []
    for start, end, _ in sorted(_author_calls(text), key=lambda m: m[0]):
        citation = text[start:end]
        method_end = start
        if start and text[start - 1] == "(" and text[end:end + 1] == ")":
            method_end = start - 1
            citation = text[method_end:end + 1]
        prefix = re.split(r";|(?<=\))\.\s+", text[:method_end])[-1]
        method = prefix.rsplit(":", 1)[-1].strip(" ,")
        examples.append([method if len(method) <= 160 else "", citation])
    if not examples:
        for marker in _MARKER.finditer(text):
            method = re.split(r"[;,]", text[:marker.start()])[-1].strip()
            examples.append([method if len(method) <= 160 else "", marker[0]])
    return examples


def boxed_figure_tree(folder, figure, reader):
    files = [folder / name for name in ("source.pdf", "cloud/result.zip", "reading/survey.json")]
    if not all(path.is_file() for path in files):
        return [], None
    signatures = tuple((p.stat().st_size, p.stat().st_mtime_ns) for p in files)
    bounds = _image_bounds(folder, signatures).get((figure["blockIndex"], figure["page"]))
    if not bounds:
        return [], None
    try:
        with files[0].open("rb") as stream:
            cells = vector_cells(PdfReader(stream).pages[figure["page"] - 1], bounds)
    except (PyPdfError, ValueError, IndexError, TypeError, KeyError):
        return [], None
    if not cells:
        return [], None
    root, children, labels = cells
    if len(children[root]) < 2:
        return [], None
    body = " ".join(block.get("text") or "" for section in reader.get("sections", [])
                    for block in section.get("blocks", []) if block.get("type") == "text").casefold()

    titles = " ".join(ref.get("title") or "" for ref in reference_catalogue(reader).values())
    vocabulary = set(re.findall(r"[a-z]+", body + " " + titles.casefold()))

    def join_printed_word(match):
        word = match[1] + match[2]
        return word if word.casefold() in vocabulary else match[0]

    def label(index):
        # TeX can concatenate successive baselines. Restore such a boundary
        # only when both words occur together in the original body.
        def restore(match):
            separated = match[1] + " " + match[2]
            return separated if separated.casefold() in body else match[0]
        printed = re.sub(r"([A-Za-z]*[a-z])([A-Z][a-z]+)", restore, labels[index])
        printed = re.sub(r"\b([A-Za-z]+)- ([a-z]+)\b", join_printed_word, printed)
        printed = re.sub(r"\s+§(\d+(?:\.\d+)*)$", r" (§\1)", printed)
        return re.sub(r"(?<=\w)(?=\(§)", " ", printed)

    rows = []
    def walk(index, parent):
        examples = _box_examples(labels[index])
        if examples:
            if parent is None or children.get(index):
                return False
            for example in examples:
                example[0] = re.sub(r"\b([A-Z]+) ([A-Z]+)\b", join_printed_word, example[0])
            rows[parent]["examples"].extend(examples)
            return True
        row = len(rows)
        rows.append({"parent": parent, "label": label(index), "examples": []})
        return all(walk(child, row) for child in children.get(index, []))

    if not all(walk(child, None) for child in children[root]):
        return [], None
    return transcribed_figure_tree(reader, figure, {"root": label(root), "nodes": rows})


def section_figure_tree(folder, figure, reader):
    """Recover section-linked cells and method/citation pairs in PDF painting order."""
    caption = _CAPTION.match(figure["text"])
    pdf = folder / "source.pdf"
    if not caption or not pdf.is_file() or type(figure.get("page")) != int or figure["page"] < 1:
        return [], None
    stat = pdf.stat()
    page = _page_text(pdf, stat.st_size, stat.st_mtime_ns, figure["page"])
    hits = [m for m in _CAPTION.finditer(page) if m[1] == caption[1]]
    if len(hits) != 1:
        return [], None
    prefix = page[:hits[0].start()].rstrip()[-16000:]
    marks = list(_SECTION.finditer(prefix))
    if not 3 <= len(marks) <= 100:
        return [], None
    preceding = prefix[:marks[0].start()].strip().splitlines()
    if not preceding or len(preceding[-1]) > 150:
        return [], None
    title = reader.get("title") or ""
    root = _restore_wrap(preceding[-1], title + " " + figure["text"])
    headings = {}
    for section in reader.get("sections", []):
        m = re.match(r"^\s*(\d+(?:\.\d+)*)\.?\s+(.+)", section.get("title") or "")
        if m:
            headings[m[1]] = m[2]
    refs = reference_catalogue(reader)
    by_author = _author_index(refs)
    nodes, by_section = [], {}
    printed_examples = set()
    numbers = [tuple(map(int, mark[2].split("."))) for mark in marks]
    if numbers != sorted(set(numbers)):
        return [], None
    for i, mark in enumerate(marks):
        section = mark[2]
        parent = section
        while "." in parent:
            parent = parent.rsplit(".", 1)[0]
            if parent in by_section:
                break
        parent_id = by_section.get(parent)
        end = marks[i + 1].start() if i + 1 < len(marks) else len(prefix)
        examples = prefix[mark.end():end].strip()
        label = _restore_wrap(mark[1].strip(), headings.get(section, "") + " " + figure["text"])
        label += " (§" + section + ")"
        nid = "fig-" + sha256(f"{figure['blockIndex']}/{section}".encode()).hexdigest()[:14]
        evidence = [{**figure, "text": label}]
        papers = _method_papers(examples, evidence, by_author, refs)
        if papers is None:
            return [], None
        if examples:
            printed_examples.add(nid)
        nodes.append({"id": nid, "parentId": parent_id, "label": label, "origin": "author",
                      "relation": "作者图示分类", "evidence": evidence, "papers": papers})
        by_section[section] = nid
    parents = {node["parentId"] for node in nodes if node["parentId"] is not None}
    if not parents or not {node["id"] for node in nodes} <= parents | printed_examples:
        return [], None
    return nodes, root


def transcribed_figure_tree(reader, figure, draft):
    """Decode a bounded image transcription, grounding publication IDs in the source bibliography."""
    if not isinstance(draft, dict):
        return [], None
    rows = draft.get("nodes")
    root = draft.get("root")
    if not isinstance(root, str) or not 2 <= len(root.strip()) <= 150 or not isinstance(rows, list) or not 2 <= len(rows) <= 100:
        return [], None
    refs = reference_catalogue(reader)
    by_author = _author_index(refs)
    numbers = unique_printed_numbers(refs)
    nodes, seen = [], set()
    for row in rows:
        if not isinstance(row, dict) or "parent" not in row:
            return [], None
        label, parent, examples = row.get("label"), row["parent"], row.get("examples", [])
        if not isinstance(label, str) or not 2 <= len(label.strip()) <= 140 or "\n" in label:
            return [], None
        if parent is not None and (type(parent) != int or not 0 <= parent < len(nodes)):
            return [], None
        label = label.strip()
        if (parent, label.casefold()) in seen or not isinstance(examples, list) or len(examples) > 80:
            return [], None
        seen.add((parent, label.casefold()))
        parent_id = nodes[parent]["id"] if parent is not None else None
        nid = "fig-" + sha256(f"{figure['blockIndex']}/{parent_id}/{label}".encode()).hexdigest()[:14]
        evidence = [{**figure, "text": label}]
        papers = {}
        for example in examples:
            if not isinstance(example, list) or len(example) != 2 or not all(isinstance(s, str) and len(s) <= 160 for s in example):
                return [], None
            method, citation = example
            match = _MARKER.fullmatch(citation)
            ids = [numbers.get(n.strip()) for n in match[1].replace("，", ",").split(",")] if match else [
                _printed_reference(citation, by_author, refs)]
            _record_example(papers, evidence, method.strip(), citation, ids)
        nodes.append({"id": nid, "parentId": parent_id, "relation": "作者图示分类", "label": label,
                      "origin": "author", "evidence": evidence, "papers": list(papers.values())})
    return nodes, root.strip()
