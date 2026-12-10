"""Upstream tree geometry used by Flash extraction."""
import re
import unicodedata

from .utils import intro_title

HAN_KANA = "\u3005-\u3007\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff"


def normalize(text):
    """Letters, digits and marks of any script, casefolded; other runs become one
    space, and none stays between two Han or kana characters: those scripts put no
    space between words, so one there is layout (letter spacing, a wrapped line)."""
    text = unicodedata.normalize("NFKC", text or "").casefold()
    text = " ".join("".join(c if unicodedata.category(c)[0] in "LMN" else " "
                            for c in text).split())
    return re.sub(f"(?<=[{HAN_KANA}]) (?=[{HAN_KANA}])", "", text)


def flatten(nodes, parent=None):
    """Depth-first walk yielding (node, parent) for every node in the tree."""
    for node in nodes:
        yield node, parent
        yield from flatten(node.get("nodes") or [], node)


def heading_at_page_start(lines, page_no, heading):
    """Is the heading the first line on its page? No when that cannot be told
    (a heading with no Latin letter to match, or a first line that a later line
    repeats, as a running header does), so the page is shared."""
    page = lines[page_no - 1]
    key = normalize(heading)
    if not page or not re.search("[a-z]", key):
        return False
    starts = [(normalize(line) + " ").startswith(key + " ") for line in page]
    return starts[0] and not any(starts[1:])


def add_intro_nodes(structure, lines=None):
    """Give every parent whose first child starts on a later page an intro child
    for the pages before it, titled "<parent title> (intro)". It ends where the
    parent's own pages do, and no later than the first child's page, the page
    before it when that child's heading opens its page."""
    for node, _ in list(flatten(structure)):
        children = node.get("nodes") or []
        first = children[0]["start_index"] if children else None
        if first is None or first <= node["start_index"]:
            continue
        opens = bool(lines) and first <= len(lines) and heading_at_page_start(
            lines, first, children[0]["title"])
        end = max(node["start_index"], min(node["end_index"], first - 1 if opens else first))
        node["nodes"] = [{"title": intro_title(node.get("title")),
                          "start_index": node["start_index"], "end_index": end}] + children
    return structure
