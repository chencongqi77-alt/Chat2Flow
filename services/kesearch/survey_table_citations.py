"""Associate cited studies with topics using the survey's printed tables and chapter headings."""
from collections import defaultdict
import re
from deal_survey.citations import NUMERIC, _number_values
from exploration import table_passages
from reference_metadata import unique_printed_numbers
from survey_evidence import _distinct_heading, _key, _terms
from survey_figure import _author_index, _printed_reference
from survey_map import _section_label


_TABLE_RANGE = re.compile(r"\b(?:tables?|tabs?\.)\s*(\d+)(?:\s*[-–—]\s*(\d+))?(?=\s*(?:[);:]|$))", re.I)
_TABLE_CAPTION = re.compile(r"^\s*(?:table|tab\.)\s*(\d+)\s*[:.\s]", re.I)
_STUDY_COLUMN = re.compile(r"(?:methods?|approach(?:es)?|models?|papers?|stud(?:y|ies)|works?)(?:\s+names?)?", re.I)
_DATA_COLUMN = re.compile(r"datasets?(?:\s*/\s*environments?)?|benchmarks?", re.I)
_CATEGORY_COLUMN = re.compile(r"(?:.+\s+)?(?:categor(?:y|ies)|strateg(?:y|ies)|domain|type)", re.I)


def _table_category(root, categories, children):
    """Follow only unambiguous row labels within the containing chapter."""
    node = root
    for name in categories:
        def words(value):
            return {re.sub(r"(?:ion|ive)$", "", w) for w in _terms(value)}
        target = words(name)
        matches = [child for child in children[node["id"]] if target and target <= words(child["label"])]
        if len(matches) != 1:
            break
        node = matches[0]
    return node


def _table_placements(folder, reader, nodes, corpus, references):
    # A numbered table named in a printed section title belongs to that section,
    # even when MinerU placed the actual appendix table after the bibliography.
    owners = defaultdict(dict)
    labels = defaultdict(list)
    children = defaultdict(list)
    local = defaultdict(list)
    locations = defaultdict(set)
    for section in reader.get("sections", []):
        for block in section.get("blocks", []):
            match = _TABLE_CAPTION.match(block.get("caption") or "")
            if block.get("kind") == "table" and match:
                locations[int(match[1])].add((section["id"], block.get("block_index")))
    for node in nodes:
        labels[_key(node["label"])].append(node)
        children[node["parentId"]].append(node)
        for sid in {e["sectionId"] for e in node["evidence"] if e["kind"] == "text"}:
            local[sid].append(node)
    for sid, section in corpus.sections.items():
        label = _section_label(corpus, sid)
        match = _TABLE_RANGE.search(label)
        if not match:
            continue
        start, end = int(match[1]), int(match[2] or match[1])
        for node in labels[_key(label)]:
            if not any(ev["sectionId"] == sid and ev["kind"] == "text" for ev in node["evidence"]):
                continue
            for number in locations:
                if start <= number <= end:
                    owners[number][node["id"]] = node
    markdown = folder / "cloud/full.md"
    if not locations or not markdown.is_file():
        return
    by_author = _author_index(references)
    by_number = unique_printed_numbers(references)
    for section, block, quote, table in table_passages(folder, reader, " ".join(markdown.read_text().split()),
                                                      include_columns=True):
        caption = table["caption"]
        match = _TABLE_CAPTION.match(caption)
        columns = table.get("columns", [])
        if not match or not columns:
            continue
        number = int(match[1])
        if len(locations[number]) != 1 or len(owners[number]) > 1:
            continue
        sid = section["id"]
        nodes_here = local[sid]
        heading = _key(_section_label(corpus, sid)) if sid in corpus.sections else ""
        physical = _distinct_heading([n for n in nodes_here if _key(n["label"]) == heading])
        named = [n for n in nodes_here if len(n["label"].split()) >= 2 and _key(n["label"]) in _key(caption)]
        node = next(iter(owners[number].values()), None)
        if node is None and named:
            longest = max(len(_key(n["label"])) for n in named)
            matches = [n for n in named if len(_key(n["label"])) == longest]
            node = _distinct_heading(matches)
        categories = []
        example = next((c for h,c in columns if re.fullmatch(r"(?:example|representative) (?:works|studies|papers)", h, re.I)), None)
        if example and physical:
            categories = list(dict.fromkeys(c for h,c in columns if _CATEGORY_COLUMN.fullmatch(h)))
            node = _table_category(physical, categories, children)
            if node is physical:
                continue
            cell = example
        else:
            if node is None:
                continue
            # Only a primary method column, or the dataset column of a dataset
            # comparison, identifies the study. Ignore citations in other cells.
            primary = [(h,c) for h,c in columns if not _CATEGORY_COLUMN.fullmatch(h)]
            if not primary:
                continue
            header, cell = primary[0]
            if not (_STUDY_COLUMN.fullmatch(header) or (_DATA_COLUMN.fullmatch(header)
                    and re.search(r"dataset|benchmark", caption, re.I))):
                continue
        marker = re.search(r"\([^()]*\b(?:18|19|20)\d{2}[a-z]?\)\s*$", cell)
        if marker:
            ids = [_printed_reference(marker[0], by_author, references)]
        else:
            ids = [by_number.get(str(n)) for m in NUMERIC.finditer(cell) for n in _number_values(m)]
        evidence = {"sectionId":section["id"], "page":block["page"], "blockIndex":block["block_index"],
                    "kind":"table", "text":" · ".join([caption, *categories, cell])}
        for rid in filter(None, ids):
            yield rid, (node, evidence, None, None)
