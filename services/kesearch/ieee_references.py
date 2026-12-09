"""Read quoted IEEE titles from MinerU and PDF text-layer bibliographies."""
import re

from deal_survey.reader import _reference_link


OPEN_QUOTE = re.compile(r"[,.:]\s+(‘‘|“)")
# The single and mixed closing-quote forms occur in the OCR after punctuation.
# An apostrophe in the middle of a word, e.g. reader’s, is never a boundary.
CLOSE_QUOTE = re.compile(r'''’’(?=[\s,.;:]|$)|(?<=[,.!?])[’”"](?=\s|$)''')
DOUBLE_CLOSE = re.compile(r'”(?=[\s,.;:]|$)|(?<=[,.!?])”')
LIGATURES = str.maketrans({"ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl"})


def printed_text(text):
    return " ".join(text.translate(LIGATURES).split())


def _printed_title(entry, number):
    if not isinstance(number, int) or not entry.startswith(f"[{number}]"):
        return None
    opening = OPEN_QUOTE.search(entry)
    if not opening:
        return None
    closing = DOUBLE_CLOSE.search(entry, opening.end()) if opening[1] == "“" else None
    if closing is None:
        if opening[1] == "“" and "’’" not in entry[opening.end():]:
            return None
        closing = CLOSE_QUOTE.search(entry, opening.end())
    if closing:
        title = printed_text(entry[opening.end():closing.start()]).rstrip(",.").rstrip()
        if 1 < len(title) <= 500:
            return title
    # This is a delimited style but the OCR lost the delimiter. Keep the
    # verbatim reference instead of guessing a title from journal abbreviations.
    return entry


def restore_ieee_titles(reader):
    """Update catalogue and section copies, preserving explicit/verified links and quotes."""
    titles = {}
    for ref in reader.get("references", []):
        entry = ref["entry"]
        title = _printed_title(entry, ref["number"])
        if title is not None:
            titles[(ref["id"], ref["number"], entry)] = title

    def update(ref):
        key = (ref["id"], ref["number"], ref["entry"])
        if key in titles:
            title = titles[key]
            ref["title"] = title
            if ref["link_kind"] == "arxiv_search":
                ref["link_kind"], ref["url"] = _reference_link(ref["entry"], None if title == ref["entry"] else title)

    for ref in reader.get("references", []):
        update(ref)
    for section in reader["sections"]:
        for ref in section["references"]:
            update(ref)
    return reader
