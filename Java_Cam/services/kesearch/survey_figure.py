"""Read a vector taxonomy when its PDF text order and column geometry agree."""
from collections import Counter, defaultdict
from functools import lru_cache
from hashlib import sha256
import json
import re
from zipfile import ZipFile

from deal_survey.reader import reference_catalogue
from pypdf import PdfReader
from pypdf.errors import PyPdfError

from exploration import file_digest
from reference_metadata import unique_printed_numbers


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
