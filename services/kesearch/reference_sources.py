"""Match direct paper sources by full title, first author and publication year."""
from collections import defaultdict
from functools import lru_cache
from http.client import HTTPException
import json
from pathlib import Path
import re
from urllib.parse import quote
from urllib.request import Request

from deal_survey.citation_identity import cited_metadata, first_author_agrees, normalize_title, title_identity_key
from deal_survey.paper_links import fetch_bounded
from deal_survey.reader import ARXIV_ENTRY, ARXIV_ID, DOI, _reference_link, reference_catalogue

from ieee_references import printed_text
from resource_links import printed_resource_url


def _printed_metadata(ref):
    # Title display normalizes PDF line wrapping and ligatures. Match author/year
    # against the same representation while retaining the original evidence.
    title, entry = ref.get("title"), ref.get("entry")
    if title and entry and title not in entry:
        return cited_metadata({**ref, "entry": printed_text(entry), "title": printed_text(title)})
    return cited_metadata(ref)


# Some bibliographies print books as "A. Author and B. Author, Title. Year."
# Require the entire entry to follow that format to avoid treating a venue as the title.
_INITIALLED_AUTHOR = r"(?:[A-Z]\.\s*)+(?:[a-z]+\s+)*[^\W\d_][\w'’-]*"
_BOOK_ENTRY = re.compile(
    rf"(?:\[\d+\]\s*)?{_INITIALLED_AUTHOR}(?:(?:,\s*(?:and\s+)?|\s+and\s+){_INITIALLED_AUTHOR})*"
    r"(?:,\s*et al\.)?,\s+(?P<title>[^.,;\[\]“”\"\n]{3,300})\.\s+(?:19|20)\d{2}\.?")


def _restore_book_title(ref):
    entry = ref.get("entry") or ""
    previous = ref.get("title")
    checks = ref.get("link_checks") or {}
    stale = bool(checks) and all(value == "insufficient_metadata" for value in checks.values())
    if previous and previous != entry and not stale:
        return False
    match = _BOOK_ENTRY.fullmatch(entry.strip())
    if not match or previous not in (None, "", entry, match["title"].strip()):
        return False
    ref["title"] = match["title"].strip()
    if ref.get("link_kind") == "arxiv_search":
        ref["link_kind"], ref["url"] = _reference_link(entry, ref["title"])
        return True
    return False


@lru_cache(maxsize=24)
def catalogue_sources(path, file_signature):
    """Export only papers whose identities were printed or verified in a public catalogue PDF."""
    try:
        works = reference_catalogue(json.loads(path.read_text()))
    except (OSError, ValueError, TypeError, KeyError):
        return []
    records = []
    for ref in works.values():
        if ref.get("link_kind") not in {"arxiv", "doi", "source"} or not ref.get("url"):
            continue
        _restore_book_title(ref)
        meta = _printed_metadata(ref)
        if not meta:
            continue
        evidence = ref.get("link_evidence") or ""
        # Avoid circular matches: a copied source cannot validate another one.
        checked = (evidence in {"publisher_bibliography", "verified_title_author_year", "openalex_title_author_year",
                                "arxiv_title_first_author", "crossref_title_author", "crossref_identical_relation",
                                "crossref_journal_location"}
                   or ref.get("link_checks", {}).get("proceedings") == "matched")
        if not checked and _reference_link(ref.get("entry") or "", ref.get("title")) != (ref["link_kind"], ref["url"]):
            continue
        author, year, _ = meta
        records.append({"title": ref["title"], "author": " ".join(author), "year": year, "link_kind": ref["link_kind"],
                        "url": ref["url"], "link_record": ref["url"], "link_evidence": "catalogue_title_author_year"})
    return records


def _source_identity(url):
    arxiv = ARXIV_ENTRY.search(url)
    if arxiv:
        return "arxiv:" + re.sub(r"v\d+$", "", arxiv[1].casefold())
    if url.lower().startswith("https://doi.org/"):
        return url.lower()
    return url

@lru_cache(maxsize=1)
def verified_sources():
    return json.loads(Path(__file__).with_name("verified_reference_sources.json").read_text())


def _metadata(url):
    request = Request(url, headers={"User-Agent": "Chat2Flow-SurveyReader/1.0"})
    return json.loads(fetch_bounded(request, timeout=5, limit=4 * 1024 * 1024))


def publisher_sources(paper_id, title):
    """Get the citing publisher's bibliography. A preprint must resolve to the same indexed work."""
    if not paper_id or not title:
        return []
    try:
        if paper_id.startswith("doi:"):
            doi = paper_id[4:]
        elif re.fullmatch(ARXIV_ID, paper_id, re.I):
            identifier = re.sub(r"v\d+$", "", paper_id)
            work = _metadata("https://api.openalex.org/works/https://doi.org/10.48550/arXiv." + identifier)
            ids = work.get("ids") or {}
            if (ids.get("arxiv") != "https://arxiv.org/abs/" + identifier
                    or title_identity_key(work.get("title") or "") != title_identity_key(title)):
                return []
            doi = (ids.get("doi") or "").removeprefix("https://doi.org/")
        else:
            return []
        if not DOI.fullmatch(doi) or doi.lower().startswith("10.48550/arxiv."):
            return []
        edition = _metadata("https://api.crossref.org/works/" + quote(doi, safe="/"))["message"]
        if ((edition.get("DOI") or "").casefold() != doi.casefold()
                or not any(title_identity_key(t) == title_identity_key(title) for t in edition.get("title", []))):
            return []
        return _publisher_entries(edition)
    except (OSError, HTTPException, ValueError, TypeError, KeyError):
        # The upstream per-reference resolvers can still run when a provider is unavailable.
        return []


def _publisher_author(name):
    name = re.sub(r"\s+et\s+al\.?$", "", name.strip())
    surname_first = re.fullmatch(r"([\w'’–-]+)\s+([A-Z][A-Z.-]{0,5})", name)
    if surname_first:
        return surname_first[2][0] + " " + surname_first[1]
    return name if " " in name else ""


def _publisher_entries(edition):
    records = []
    for row in edition.get("reference", []):
        unstructured = row.get("unstructured") or ""
        if len({re.sub(r"v\d+$", "", m[1].casefold()) for m in ARXIV_ENTRY.finditer(unstructured)}) > 1:
            continue
        doi = row.get("DOI") or ""
        doi_url = "https://doi.org/" + quote(doi, safe="/():;-._") if DOI.fullmatch(doi) else None
        kind, url = _reference_link(unstructured, row.get("article-title"))
        if kind == "arxiv_search" and doi_url:
            kind, url = "doi", doi_url
        if kind == "arxiv_search":
            continue
        if kind == "doi" and doi_url and url.casefold() != doi_url.casefold():
            continue
        title, author, year = row.get("article-title"), row.get("author"), row.get("year")
        venue = None
        if not (title and author and year):
            # Springer deposits e.g. 'Caruana R (1997) Multitask learning. Mach Learn 28:41–75'.
            entry = re.match(r"^(.+?)\s*\(((?:19|20)\d\d)\)\s+(.+?)(?:\.\s|\.$|$)", unstructured)
            if not entry:
                continue
            author, year, title = entry.groups()
            venue = re.match(r"\s*In:\s*([^,.;]+)", unstructured[entry.end():], re.I)
        authors = author.split(",")
        first = _publisher_author(authors[0])
        if not first:
            continue
        records.append({"title": title, "author": first, "year": str(year), "link_kind": kind, "url": url,
                        "second_author": _publisher_author(authors[1]) if len(authors) > 1 else "",
                        "venue": venue[1].strip() if venue else "",
                        "alternate_urls": [doi_url] if doi_url and url.casefold() != doi_url.casefold() else [],
                        "link_record": "https://api.crossref.org/works/" + edition["DOI"]})
    return records


def _matching_records(ref, candidates):
    metadata = _printed_metadata(ref)
    if metadata:
        name, year, _ = metadata
        return [r for r in candidates if r["year"] == year and first_author_agrees(name, normalize_title(r["author"]).split())]
    # Missing years are common in conference citations. Use the author pair
    # and conference printed in both sources; bibliography numbering can change between editions.
    before, found, venue = (ref.get("entry") or "").partition(ref["title"])
    if not found or re.search(r"\b(?:19|20)\d{2}\b", before + " " + venue):
        return []
    printed = re.sub(r"^\s*(?:\[\d+\]|\d+[.)])\s*", "", before)
    names = [normalize_title(s).split() for s in re.split(r",\s*(?:and\s+)?|\s+and\s+", printed, maxsplit=2)[:2]]
    if len(names) != 2 or any(len(name) < 2 for name in names):
        return []
    conference = normalize_title(venue).removeprefix("in ")
    matches = [r for r in candidates if r.get("second_author") and r.get("venue")
               and r.get("link_evidence") != "catalogue_title_author_year"
               and normalize_title(r["venue"]) == conference
               and first_author_agrees(names[0], normalize_title(r["author"]).split())
               and first_author_agrees(names[1], normalize_title(r["second_author"]).split())]
    return matches if len({r["year"] for r in matches}) == 1 else []


def apply_reference_sources(reader, publisher=()):
    """Apply trusted identities; report recovered titles that still need a provider lookup."""
    catalogue = reference_catalogue(reader)
    recovered = []
    by_title = defaultdict(list)
    for record in (*verified_sources(), *publisher):
        by_title[title_identity_key(record["title"])].append(record)
    for ref in catalogue.values():
        if ref.get("link_kind") == "resource":
            continue
        if not ref.get("url"):
            ref["link_kind"], ref["url"] = _reference_link(ref.get("entry") or "", ref.get("title"))
        elif not ref.get("link_kind"):
            ref["link_kind"] = "arxiv_search" if ref["url"].startswith("https://arxiv.org/search") else "source"
        if _restore_book_title(ref):
            recovered.append(ref)
        if ref["link_kind"] == "arxiv_search":
            entry = ref.get("entry") or ""
            resource = printed_resource_url(entry)
            if resource:
                ref.update(url=resource, link_kind="resource", link_evidence="printed_resource_url", link_record=resource)
            else:
                kind, url = _reference_link(entry, ref.get("title"))
                if kind != "arxiv_search":
                    ref.update(url=url, link_kind=kind, link_evidence="printed_identifier", link_record=url)
        if ref["link_kind"] == "resource":
            continue
        candidates = by_title.get(title_identity_key(ref.get("title") or ""), [])
        matches = _matching_records(ref, candidates) if candidates else []
        if not matches:
            continue
        primary_records = [m for m in matches if m.get("link_evidence") != "catalogue_title_author_year"]
        if primary_records:
            matches = primary_records
        elif ref["link_kind"] != "arxiv_search":
            continue
        published = [m for m in matches if m.get("link_record")]
        # An arXiv page and DOI deposited together identify two editions. Rows
        # sharing no identifier do not corroborate one another.
        editions = [{_source_identity(u) for u in (m["url"], *m.get("alternate_urls", []))} for m in published]
        if len(editions) > 1 and not set.intersection(*editions):
            matches = [m for m in matches if not m.get("link_record")]
            if not matches:
                continue
        if ref["link_kind"] == "arxiv_search":
            match = matches[0]
            evidence = "verified_title_author_year" if _printed_metadata(ref) else "verified_title_two_authors_venue"
            ref.update(url=match["url"], link_kind=match["link_kind"],
                       link_evidence=match.get("link_evidence") or ("publisher_bibliography" if match.get("link_record") else evidence),
                       link_record=match.get("link_record") or match["url"])
        urls = list(ref.get("alternate_urls") or [])
        for match in matches:
            urls.extend([match["url"], *match.get("alternate_urls", [])])
        seen = {ref["url"].casefold()}
        alternates = []
        for url in urls:
            if url.casefold() not in seen:
                alternates.append(url)
                seen.add(url.casefold())
        if alternates:
            ref["alternate_urls"] = alternates
    keys = ("title", "link_kind", "url", "link_evidence", "link_record", "alternate_urls", "link_checks", "link_checked_at")
    copies = [ref for section in reader.get("sections", []) for ref in section.get("references", [])]
    for ref in [*copies, *reader.get("bibliography", [])]:
        source = catalogue[ref["id"]]
        ref.update({k: source[k] for k in keys if k in source})
    return [ref for ref in recovered if ref["link_kind"] == "arxiv_search"]


def resolved_reference_catalogue(reader):
    """Return reference identities and editions as displayed by the reading assistant."""
    apply_reference_sources(reader)
    return reference_catalogue(reader)
