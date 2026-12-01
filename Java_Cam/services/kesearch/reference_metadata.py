"""Interpret dates and numbered bibliography entries shared by the reader views."""
from collections import defaultdict
from datetime import date
import re


YEAR = re.compile(r"(?<![\w./-])((?:18|19|20)\d\d)[a-z]?(?![\w/]|\.\d)", re.I)
NONDATES = re.compile(
    r"(?:https?://|www\.)\S+|\b10\.\d{4,9}/\S+|\barxiv\s*:\s*\S+"
    r"|\b(?:pp?\.|pages?|vol\.|no\.)\s*[\d,]+(?:\s*[-–—]\s*[\d,]+)?"
    r"|\b\d+(?:\(\d+\))?:\s*\d+(?:\s*[-–—]\s*\d+)?|\b\d+\s*[-–—]\s*\d+\b"
    r"|\b(?:accessed|retrieved(?:\s+(?:on|from))?|last visited)\b[^;]*|(?:访问日期|访问于)[^;；]*", re.I)


def publication_year(ref):
    title = " ".join((ref.get("title") or "").split())
    entry = " ".join((ref.get("entry") or "").split())
    identified = title and title.casefold() != entry.casefold() and title.casefold() in entry.casefold()
    entry = re.sub(re.escape(title), " ", entry, count=1, flags=re.I) if identified else entry
    entry, quoted = re.subn(r'[“"][^”"]+[”"]', " ", entry)
    entry = NONDATES.sub(" ", entry)
    if identified or quoted:
        dates = {int(y) for y in YEAR.findall(entry)}
    else:
        # Without a separate title, only author-year parentheses and explicitly
        # delimited terminal dates can distinguish a date from a number in a title.
        dates = {int(y) for y in re.findall(r"\(((?:18|19|20)\d\d)[a-z]?\)", entry)}
        tail = re.search(r"[,.;，。]\s*((?:18|19|20)\d\d)[a-z]?\s*[.)。]?\s*$", entry)
        if tail:
            dates.add(int(tail[1]))
    structured = str(ref.get("publication_year") or ref.get("year") or "")
    if re.fullmatch(r"(?:18|19|20)\d\d", structured):
        dates.add(int(structured))
    if len(dates) == 1:
        year = dates.pop()
        if year <= date.today().year:
            return year
    return None


def printed_number(ref):
    value = str(ref.get("number", ""))
    return int(value) if value.isdecimal() and len(value) <= 6 else None


def unique_printed_numbers(catalogue):
    """A printed number identifies a paper only when it names a single entry."""
    matches = defaultdict(list)
    for rid, ref in catalogue.items():
        if ref.get("number") is not None:
            matches[str(ref["number"])].append(rid)
    return {number: ids[0] for number, ids in matches.items() if len(ids) == 1}
