"""Recognise references that cite a website itself, including named datasets."""
import re
from urllib.parse import urlsplit


def resource_reference_ids(catalogue):
    return {rid for rid, ref in catalogue.items() if ref.get("link_kind") == "resource"
            or printed_resource_url(ref.get("entry") or "")}


def printed_resource_url(entry):
    text = re.sub(r"^\s*(?:\[\d+\]|\d+[.)])\s*", "", entry).strip()
    # Software citations often print a maintainer, year and repository name,
    # followed by the repository itself and its access date.
    repository = re.fullmatch(r"[^\n]+?\.\s+(?:19|20)\d{2}\.\s+([\w -]{2,100})\.\s+"
                              r"(https://github\.com/[\w.-]+/([\w.-]+?))/?"
                              r"(?:\s+Accessed (?:on )?.+)?\.?", text, re.I)
    if repository and re.sub(r"[-_\s]", "", repository[1].casefold()) == re.sub(r"[-_]", "", repository[3].casefold()):
        return repository[2]
    if text.startswith(('"', '“')):
        label = re.match(r'^["“]([^"”]+)["”][.,]?\s+', text)
        if not label or not re.search(r"\b(?:corpus|dataset|database|benchmark)\b|数据集|语料库", label[1], re.I):
            return None
        text = text[label.end():]
    # Require a whole URL followed only by optional citation punctuation and a year.
    match = re.fullmatch(r"(https?://[^\s<>\"“”]+?)(?:,\s+(?:19|20)\d{2})?\.?", text)
    if not match:
        return None
    url = re.sub(r"\\([_~%&#])", r"\1", match[1])
    if "\\" in url or re.search(r"[\x00-\x20\x7f]", url):
        return None
    try:
        parsed = urlsplit(url)
        host = parsed.hostname or ""
        if parsed.username is not None or parsed.password is not None or parsed.port not in (None, 80, 443):
            return None
    except ValueError:
        return None
    if not re.fullmatch(r"(?:[a-z0-9-]+\.)+[a-z]{2,63}", host) or host.endswith((".local", ".localhost", ".internal", ".home.arpa")):
        return None
    return url
