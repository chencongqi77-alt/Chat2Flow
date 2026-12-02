#!/usr/bin/env python3
"""Review historical survey candidates against the Chat2Flow catalogue and verified metadata."""

import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date
import json
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from unicodedata import normalize
from urllib.parse import parse_qs, unquote, urlsplit


ROOT = Path(__file__).resolve().parents[1]
LIBRARY = ROOT / "data/SurveyLibrary"
ARXIV = r"\d{2}(?:0[1-9]|1[0-2])\.\d{4,5}"
ARXIV_HOSTS = {"arxiv.org", "www.arxiv.org", "export.arxiv.org"}
ROW = re.compile(
    rf"^\| (\d+) \| \[(.+)\]\(https://arxiv\.org/abs/({ARXIV})\) \| "
    r"[^|]+ · `([a-z0-9-]+)` \| (\d{4}-\d{2}-\d{2})；([^|]+) \| (.+) \|$"
)
LINK = re.compile(r"\[([^\]]+)\]\((https://[^)]+)\)")
BATCH2_HEADING = re.compile(r"^#### (B2-\d{3})\. (.+)$", re.M)
BATCH2_FIELD = re.compile(r"^- \*\*([^*]+)\*\*：(.+)$", re.M)
ACL_ID = re.compile(r"\d{4}\.[a-z0-9-]+(?:\.[a-z0-9-]+)+")
OPENREVIEW_ID = re.compile(r"[A-Za-z0-9_-]{4,64}")


@dataclass(frozen=True)
class Candidate:
    number: int
    title: str
    arxiv_id: str
    branch: str
    claimed_date: str
    publication: str
    recommendation: str


def taxonomy_branches(path):
    if path.suffix.lower() != ".json":
        ids = re.findall(r"^\| [^|]+ \| `([a-z0-9-]+)` \|$", path.read_text(encoding="utf-8"), re.M)
        return {topic_id: topic_id for topic_id in ids}

    branches = {}
    for root in read_json(path):
        for topic in (root, *(root.get("children") or ())):
            topic_id = topic["id"]
            for name in (topic_id, *(topic.get("aliases") or ())):
                if branches.setdefault(name, topic_id) != topic_id:
                    raise ValueError(f"Conflicting taxonomy alias {name}")
    return branches


def read_candidates(path, taxonomy):
    branches = taxonomy_branches(taxonomy)
    candidates = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not re.match(r"^\| \d+ \|", line):
            continue
        match = ROW.fullmatch(line)
        if match is None:
            raise ValueError(f"Malformed candidate row: {line}")
        number, title, arxiv_id, branch, claimed_date, publication, recommendation = match.groups()
        if not arxiv_id.startswith("26") or date.fromisoformat(claimed_date).year != 2026 or branch not in branches:
            raise ValueError(f"Invalid year, identifier or branch in candidate {number}")
        candidates.append(Candidate(int(number), title, arxiv_id, branches[branch], claimed_date, publication, recommendation))
    if [paper.number for paper in candidates] != list(range(1, 151)):
        raise ValueError("Expected 150 candidates in consecutive order")
    if len({paper.arxiv_id for paper in candidates}) != len(candidates):
        raise ValueError("Duplicate arXiv identifier in the candidate list")
    return candidates


def title_key(title):
    return "".join(ch for ch in normalize("NFKC", title).casefold() if ch.isalnum())


def arxiv_identifier(value, path):
    parsed = urlsplit(value or "")
    if (parsed.scheme not in {"http", "https"} or parsed.netloc not in ARXIV_HOSTS
            or parsed.query or parsed.fragment):
        return None
    extension = r"(?:\.pdf)?" if path == "pdf" else ""
    match = re.fullmatch(rf"/{path}/({ARXIV})(v[1-9]\d*)?{extension}", parsed.path)
    return match.groups() if match else None


def doi_key(value):
    value = unquote((value or "").strip()).casefold()
    value = re.sub(r"^(?:doi:\s*|https?://(?:dx\.)?doi\.org/)", "", value)
    return value if re.fullmatch(r"10\.\d{4,9}/\S+", value) else None


def catalogue_keys(papers):
    keys = defaultdict(set)
    for paper in papers:
        paper_id = paper["id"]
        url = paper["url"]
        doi = doi_key(paper_id) or doi_key(url) or doi_key(paper.get("doi"))
        arxiv = arxiv_identifier(url, "abs") or arxiv_identifier(paper.get("pdfUrl") or "", "pdf")
        if re.fullmatch(ARXIV, paper_id):
            keys[("arxiv", paper_id)].add(paper_id)
        if arxiv:
            keys[("arxiv", arxiv[0])].add(paper_id)
        if doi:
            keys[("doi", doi)].add(paper_id)
        keys[("title", title_key(paper["title"]))].add(paper_id)
    return keys


def same_authors(arxiv, publisher):
    arxiv_authors = [title_key(name) for name in arxiv.get("authors", [])]
    publisher_authors = [title_key(name) for name in publisher.get("authors", [])]
    if not arxiv_authors or not publisher_authors or arxiv_authors[0] != publisher_authors[0]:
        return False
    shorter, longer = sorted((set(arxiv_authors), set(publisher_authors)), key=len)
    return shorter.issubset(longer)


def publication_record(candidate, evidence, arxiv):
    claim = candidate.publication
    link = LINK.search(claim)
    source_title = evidence.get("title")
    reviewed = evidence.get("status") == "verified" and bool(evidence.get("url"))
    source_matches = not link or link[2] in {evidence.get("claimUrl"), evidence.get("url"), evidence.get("evidenceUrl")}
    exact_title = source_title and title_key(source_title) == title_key(candidate.title)
    confirmed_retitle = source_title and evidence.get("identityEvidence") and same_authors(arxiv, evidence)
    if reviewed and source_matches and (exact_title or confirmed_retitle):
        claim = LINK.sub(r"\1", claim).removeprefix("已核实 ")
        record = {"status": "publisher_verified", "claim": evidence.get("venue") or claim, "url": evidence["url"]}
        for key in ("venue", "published", "publishedOnline", "publishedPrint", "publicationType",
                    "evidenceUrl", "surveyCertification"):
            if evidence.get(key) is not None:
                record[key] = evidence[key]
        return record
    if not link:
        status = "author_reported" if claim.startswith("作者元数据：") else "preprint"
        record = {"status": status, "claim": claim, "url": None}
        if status == "author_reported":
            note = arxiv.get("journalRef") or arxiv.get("comment")
            if note:
                record["authorNote"] = note
        return record

    claim = LINK.sub(r"\1", claim).removeprefix("已核实 ")
    mismatch = source_matches and source_title and title_key(source_title) != title_key(candidate.title)
    return {"status": "publisher_mismatch" if mismatch else "publisher_unverified", "claim": claim, "url": None}


def alternate_titles(candidate, arxiv, publisher, official_title, publication):
    publisher_title = publisher.get("title") if publication["status"] == "publisher_verified" else None
    if title_key(candidate.title) == title_key(official_title):
        return [publisher_title] if publisher_title and title_key(publisher_title) != title_key(official_title) else []
    alternatives = arxiv.get("alternateTitles", [])
    if (not publisher_title or not same_authors(arxiv, publisher)
            or not any(title_key(title) == title_key(candidate.title) for title in alternatives)):
        return None
    return list(dict.fromkeys(alternatives))


def reconcile(candidates, base, verification, publisher_verification):
    keys = catalogue_keys(base)
    changed = set()
    papers = []
    report = []
    for candidate in candidates:
        observed = verification.get(candidate.arxiv_id, {})
        publisher = publisher_verification.get(candidate.arxiv_id, {})
        result = {"number": candidate.number, "arxivId": candidate.arxiv_id, "title": candidate.title,
                  "topic": candidate.branch, "claimedPublished": candidate.claimed_date,
                  "publicationClaim": candidate.publication, "recommendation": candidate.recommendation, "verification": observed,
                  "publisherVerification": publisher}
        report.append(result)
        if observed.get("status") != "verified":
            result.update(status="skipped", reason=observed.get("status", "missing_verification"))
            continue

        source = arxiv_identifier(observed.get("sourceUrl"), "abs")
        pdf = arxiv_identifier(observed.get("pdfUrl"), "pdf")
        official_title = " ".join(observed.get("title", "").split())
        if not source or source[0] != candidate.arxiv_id or (pdf and pdf[0] != candidate.arxiv_id):
            result.update(status="skipped", reason="source_id_mismatch")
            continue
        if observed.get("pdfUrl") and not pdf:
            result.update(status="skipped", reason="invalid_pdf_url")
            continue
        publication = publication_record(candidate, publisher, observed)
        alternate = alternate_titles(candidate, observed, publisher, official_title, publication)
        if not official_title or alternate is None:
            result.update(status="skipped", reason="title_mismatch")
            continue
        try:
            published = date.fromisoformat(observed.get("published", "")[:10])
            updated = date.fromisoformat(observed["updated"][:10]) if observed.get("updated") else None
        except (TypeError, ValueError):
            result.update(status="skipped", reason="invalid_official_date")
            continue
        if published.year != 2026 or (updated and updated < published):
            result.update(status="skipped", reason="ineligible_official_date")
            continue

        reported_arxiv_doi = doi_key(observed.get("arxivDoi"))
        if reported_arxiv_doi and reported_arxiv_doi != f"10.48550/arxiv.{candidate.arxiv_id}":
            result.update(status="skipped", reason="arxiv_doi_mismatch")
            continue
        arxiv_reported_doi = doi_key(observed.get("doi"))
        if arxiv_reported_doi and arxiv_reported_doi.startswith("10.48550/arxiv."):
            if arxiv_reported_doi != f"10.48550/arxiv.{candidate.arxiv_id}":
                result.update(status="skipped", reason="arxiv_doi_mismatch")
                continue
            arxiv_reported_doi = None
        publisher_doi = doi_key(publisher.get("doi")) if publication["status"] == "publisher_verified" else None
        if arxiv_reported_doi and publisher_doi and arxiv_reported_doi != publisher_doi:
            result["doiDiscrepancy"] = {"arxivReported": arxiv_reported_doi, "publisher": publisher_doi}
        doi = publisher_doi or arxiv_reported_doi

        identifiers = [("arxiv", candidate.arxiv_id)]
        identifiers.extend(("title", title_key(title)) for title in [official_title, *alternate])
        if doi:
            identifiers.append(("doi", doi))
        matches = set().union(*(keys[key] for key in identifiers))
        if len(matches) > 1:
            result.update(status="skipped", reason="ambiguous_duplicate", matchingIds=sorted(matches))
            continue
        paper_id = next(iter(matches), candidate.arxiv_id)
        if paper_id in changed:
            result.update(status="skipped", reason="duplicate_candidate", catalogId=paper_id)
            continue

        version = (pdf[1] if pdf else None) or source[1] or ""
        if observed.get("versionedId"):
            confirmed = re.fullmatch(rf"{re.escape(candidate.arxiv_id)}(v[1-9]\d*)", observed["versionedId"])
            if not confirmed or (version and version != confirmed[1]):
                result.update(status="skipped", reason="source_version_mismatch")
                continue
            version = confirmed[1]
        labels = []
        if candidate.branch == "interpretability" and "mechanistic interpretability" in official_title.casefold():
            labels.append("mechanistic-interpretability")
        papers.append({"id": paper_id, "arxivId": candidate.arxiv_id, "title": official_title, "year": published.year,
                       "url": f"https://arxiv.org/abs/{candidate.arxiv_id}",
                       "pdf": f"https://arxiv.org/pdf/{candidate.arxiv_id}{version}", "topics": [candidate.branch],
                       "labels": labels, "alternateTitles": alternate, "published": published.isoformat(),
                       "updated": updated.isoformat() if updated else None, "doi": doi, "publication": publication})
        changed.add(paper_id)
        for key in identifiers:
            keys[key].add(paper_id)
        result.update(status="updated" if matches else "added", catalogId=paper_id,
                      dateCorrected=published.isoformat() != candidate.claimed_date, publication=publication)

    totals = Counter(record["status"] for record in report)
    publications = Counter(paper["publication"]["status"] for paper in papers)
    return {"papers": papers}, {"candidates": len(candidates), "added": totals["added"], "updated": totals["updated"],
                                "skipped": totals["skipped"], "publicationStatus": dict(publications), "items": report}


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, data, mode):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as temporary:
        pending = Path(temporary.name)
        try:
            json.dump(data, temporary, indent=2, ensure_ascii=False)
            temporary.write("\n")
            temporary.close()
            pending.chmod(mode)
            pending.replace(path)
        finally:
            pending.unlink(missing_ok=True)


@dataclass(frozen=True)
class Batch2Candidate:
    number: str
    title: str
    source_id: str
    claimed_ids: tuple[str, ...]
    claimed_titles: tuple[str, ...]
    topics: tuple[str, ...]
    year_basis: str
    claimed_date: str
    publication_claim: str
    recommendation: str
    source_links: tuple[tuple[str, str], ...]


def read_batch2(path, taxonomy):
    branches = taxonomy_branches(taxonomy)
    sections = path.read_text(encoding="utf-8").split("## 4. 完整推荐清单", 1)[1].split("## 5.", 1)[0]
    blocks = BATCH2_HEADING.split(sections)[1:]
    candidates = []
    for number, title, body in zip(blocks[::3], blocks[1::3], blocks[2::3], strict=True):
        fields = dict(BATCH2_FIELD.findall(body))
        primary = re.findall(r"`([a-z0-9-]+)`", fields["主分支"])
        secondary = re.findall(r"`([a-z0-9-]+)`", fields["辅分支"])
        claimed_topics = (*primary, *secondary)
        topics = tuple(branches.get(topic) for topic in claimed_topics)
        if len(primary) != 1 or len(secondary) > 2 or len(set(topics)) != len(topics) or None in topics:
            raise ValueError(f"Invalid topics in {number}: {claimed_topics}")
        ids = tuple(re.findall(r"`([^`]+)`", fields["记录键"]))
        if not ids or not re.fullmatch(r"(?:arxiv|doi|acl|openreview|author):\S+", ids[0]):
            raise ValueError(f"Missing identity for {number}")
        year_claim = fields["年份依据"]
        claimed_date = iso_date(re.search(r"\*\*([^*]+)\*\*", year_claim)[1])
        if not claimed_date or not claimed_date.startswith("2026"):
            raise ValueError(f"Invalid date in {number}: {year_claim}")
        if year_claim.startswith("arXiv"):
            year_basis = "arxiv_submission"
        elif year_claim.startswith("已核验的非 arXiv"):
            year_basis = "public_version"
        elif year_claim.startswith("正式发表记录"):
            year_basis = "publication"
        else:
            raise ValueError(f"Invalid year basis in {number}: {year_claim}")
        aliases = tuple(alias.strip().rstrip("。") for alias in fields.get("已知题名别名", "").split("；") if alias.strip())
        candidates.append(Batch2Candidate(number, title, ids[0], ids, aliases, topics, year_basis, claimed_date,
                                          fields["发表状态"], fields["推荐理由"], tuple(LINK.findall(fields["来源"]))))
    if [c.number for c in candidates] != [f"B2-{i:03}" for i in range(1, 84)]:
        raise ValueError("Expected 83 consecutive Batch2 records")
    if len({c.source_id for c in candidates}) != len(candidates):
        raise ValueError("Batch2 source IDs must be unique")
    return candidates


def iso_date(value):
    """Keep a source's year/month/day precision; timestamps are normalized to their source date."""
    if not isinstance(value, str):
        return None
    match = re.fullmatch(r"(\d{4})(?:[-/](\d{1,2})(?:[-/](\d{1,2})(?:T.+)?)?)?", value.strip())
    if not match:
        return None
    year, month, day = match.groups()
    try:
        date(int(year), int(month or 1), int(day or 1))
    except ValueError:
        return None
    return "-".join(part.zfill(2) for part in (year, month, day) if part is not None)


def secure_url(url):
    if not isinstance(url, str) or not url or any(c.isspace() for c in url):
        return False
    try:
        value = urlsplit(url)
        return value.scheme == "https" and bool(value.hostname) and value.username is None and value.password is None
    except ValueError:
        return False


def identity_keys(value):
    """Normalize authoritative DOI, arXiv and publisher identifiers without guessing at DOI aliases."""
    result = set()
    if not isinstance(value, str) or not value:
        return result
    arxiv = re.fullmatch(rf"(?:arxiv:)?({ARXIV})(?:v[1-9]\d*)?", value, re.I)
    arxiv_url = arxiv_identifier(value, "abs") or arxiv_identifier(value, "pdf")
    doi = doi_key(value)
    if arxiv or arxiv_url:
        result.add("arxiv:" + (arxiv[1] if arxiv else arxiv_url[0]))
    if doi:
        result.add("doi:" + doi)
        arxiv_doi = re.fullmatch(rf"10\.48550/arxiv\.({ARXIV})(?:v[1-9]\d*)?", doi)
        if arxiv_doi:
            result.add("arxiv:" + arxiv_doi[1])
        acl_doi = re.fullmatch(r"10\.18653/(?:v1/)?(.+)", doi)
        if acl_doi and ACL_ID.fullmatch(acl_doi[1]):
            result.add("acl:" + acl_doi[1])
    if value.startswith("acl:") and ACL_ID.fullmatch(value[4:]):
        result.add(value)
    if value.startswith("openreview:") and OPENREVIEW_ID.fullmatch(value[11:]):
        result.add(value)
    if value.startswith("author:"):
        result.add(value)
    if secure_url(value):
        parsed = urlsplit(value)
        if parsed.hostname == "aclanthology.org":
            acl_id = parsed.path.strip("/").removesuffix(".pdf")
            if ACL_ID.fullmatch(acl_id):
                result.add("acl:" + acl_id)
        if parsed.hostname == "openreview.net" and parsed.path in {"/forum", "/pdf"}:
            paper_id = parse_qs(parsed.query).get("id", [""])[0]
            if OPENREVIEW_ID.fullmatch(paper_id):
                result.add("openreview:" + paper_id)
    return result


def paper_keys(paper):
    publication = paper.get("publication") or {}
    identifiers = [paper.get(k) for k in ("id", "arxivId", "doi", "sourceRecordId", "url", "pdf", "pdfUrl")]
    identifiers += [publication.get("url"), *paper.get("identifiers", [])]
    identifiers += [source["url"] for source in paper.get("sourceUrls", []) if source["kind"] != "listed"]
    keys = set().union(*(identity_keys(value) for value in identifiers))
    for title in [paper.get("title"), *paper.get("alternateTitles", [])]:
        if title:
            keys.add("title:" + title_key(title))
    return keys


def source_links(candidate, observed, url, pdf, publication):
    rows = {}

    def add(kind, link, label):
        if secure_url(link):
            rows.setdefault(link, {"kind": kind, "url": link, "label": label})

    add("record", url, "论文记录")
    add("publisher", publication.get("url"), "正式发表")
    add("pdf", pdf, "全文 PDF")
    add("publisher_pdf", (observed.get("publication") or {}).get("publisherPdfUrl"), "出版方 PDF")
    add("public_version", observed.get("publicVersionUrl"), "公开版本")
    add("evidence", publication.get("evidenceUrl"), "出版核验来源")
    for evidence in observed.get("evidenceUrls", []):
        add("evidence", evidence, "核验来源")
    for label, link in candidate.source_links:
        add("listed", link, label)
    return list(rows.values())


def build_batch2(candidate, observed):
    if observed.get("status") != "verified":
        return None, observed.get("status", "missing_verification")
    title = " ".join(observed.get("title", "").split())
    alternate = [candidate.title, *candidate.claimed_titles, *observed.get("alternateTitles", [])]
    verified_titles = {title_key(t) for t in [title, *observed.get("alternateTitles", [])]}
    if not title or verified_titles.isdisjoint(title_key(t) for t in [candidate.title, *candidate.claimed_titles]):
        return None, "title_mismatch"
    authors = observed.get("authors", [])
    abstract = (observed.get("abstract") or "").strip()
    if not authors or not all(isinstance(name, str) and name.strip() for name in authors):
        return None, "missing_verified_authors"

    arxiv = observed.get("arxivId")
    published = iso_date(observed.get("published")) if arxiv else None
    updated = iso_date(observed.get("updated")) if arxiv else None
    url = observed.get("sourceUrl")
    if not secure_url(url):
        return None, "missing_verified_source"
    if candidate.source_id.startswith("arxiv:") and candidate.source_id != f"arxiv:{arxiv}":
        return None, "arxiv_id_mismatch"
    if arxiv and (not re.fullmatch(ARXIV, arxiv) or not published or len(published) != 10
                  or updated and (len(updated) != 10 or updated < published)
                  or f"arxiv:{arxiv}" not in identity_keys(url)):
        return None, "invalid_arxiv_evidence"
    observed_publication = observed.get("publication") or {}
    publication = {field: observed_publication[field] for field in (
        "status", "claim", "url", "venue", "published", "publishedOnline", "publishedPrint", "publicationType",
        "evidenceUrl", "surveyCertification", "authorNote",
    ) if field in observed_publication}
    status = publication.get("status")
    if status not in {"publisher_verified", "publisher_unverified", "publisher_mismatch", "author_reported", "preprint"}:
        return None, "invalid_publication_status"
    if status == "publisher_verified" and not secure_url(publication.get("url")):
        return None, "missing_publisher_source"
    for field in ("published", "publishedOnline", "publishedPrint"):
        if field in publication:
            publication[field] = iso_date(publication[field])
    publication["claim"] = publication.get("claim") or publication.get("venue") or candidate.publication_claim.replace("**", "")
    public_date = iso_date(observed.get("publicVersionDate"))
    publication_date = iso_date(observed.get("publicationDate")) or publication.get("published")
    if publication_date and status == "publisher_verified":
        publication["published"] = publication_date
    supplied_dates = [d for d in (published, public_date, publication_date) if d]
    if any(d[:4] < "2026" for d in supplied_dates):
        return None, "earlier_public_record"
    dates = {"arxiv_submission": published, "public_version": public_date, "publication": publication_date}
    basis = candidate.year_basis
    if not dates[basis] or not dates[basis].startswith("2026"):
        return None, "missing_2026_year_evidence"
    if basis == "publication" and status != "publisher_verified":
        return None, "unverified_publication_year"

    doi = doi_key(observed.get("doi"))
    identifiers = identity_keys(url) | identity_keys(publication.get("url")) | identity_keys(doi)
    evidence_ids = [observed.get("repositoryDoi"), observed.get("alternateDoi"), *observed.get("identifiers", [])]
    identifiers.update(set().union(*(identity_keys(value) for value in evidence_ids)))
    if arxiv:
        identifiers.add(f"arxiv:{arxiv}")
    elif candidate.source_id.startswith("author:"):
        identifiers.add(candidate.source_id)
    if not arxiv and candidate.source_id.startswith(("acl:", "openreview:")) and candidate.source_id not in identifiers:
        return None, "source_record_id_mismatch"
    if not arxiv and candidate.source_id.startswith("doi:"):
        if not identity_keys(candidate.source_id) & identifiers:
            return None, "source_doi_mismatch"
        identifiers.update(identity_keys(candidate.source_id))
    paper_id = arxiv or (f"doi:{doi}" if doi else candidate.source_id)

    pdf = observed.get("pdfUrl") if observed.get("pdfStatus") == "verified" else None
    pdf = pdf if secure_url(pdf) else None
    labels = []
    alternate = list(dict.fromkeys(t for t in alternate if t and t != title))
    entry = {"id": paper_id, "arxivId": arxiv, "title": title, "year": 2026, "url": url, "pdf": pdf,
             "topics": list(candidate.topics), "labels": labels, "alternateTitles": alternate,
             "published": published, "updated": updated, "doi": doi, "publication": publication,
             "sourceRecordId": candidate.source_id, "identifiers": sorted(identifiers),
             "sourceUrls": source_links(candidate, observed, url, pdf, publication),
             "yearBasis": basis, "publicVersionDate": public_date, "authors": authors, "abstract": abstract or None,
             "abstractLanguage": (observed.get("abstractLanguage") or "en") if abstract else None,
             "access": "open_pdf" if pdf else "source_only",
             "license": observed.get("licenseUrl") or observed.get("license") or observed.get("rightsUrl"),
             "curationNote": candidate.recommendation}
    return entry, None


def reconcile_batch2(candidates, existing, verification):
    by_key = defaultdict(set)
    by_id = {paper["id"]: paper for paper in existing}
    for paper in existing:
        for key in paper_keys(paper):
            by_key[key].add(paper["id"])
    imported = {}
    report = []
    for candidate in candidates:
        observed = verification.get(candidate.number, {})
        entry, reason = build_batch2(candidate, observed)
        result = {"number": candidate.number, "sourceRecordId": candidate.source_id, "title": candidate.title,
                  "topics": list(candidate.topics), "claimedIdentifiers": list(candidate.claimed_ids),
                  "claimedYearBasis": candidate.year_basis,
                  "claimedDate": candidate.claimed_date, "publicationClaim": candidate.publication_claim,
                  "verification": observed}
        report.append(result)
        if entry is None:
            result.update(status="skipped" if reason == "earlier_public_record" else "review", reason=reason)
            continue
        keys = paper_keys(entry)
        matches = set().union(*(by_key[key] for key in keys))
        if len(matches) > 1:
            result.update(status="review", reason="ambiguous_duplicate", matchingIds=sorted(matches))
            continue
        paper_id = next(iter(matches), entry["id"])
        if paper_id in imported:
            result.update(status="skipped", reason="duplicate_candidate", catalogId=paper_id)
            continue
        if matches:
            previous = by_id[paper_id]
            identity = keys & paper_keys(previous)
            if all(key.startswith("title:") for key in identity):
                prior_authors = previous.get("authors")
                if not prior_authors or not same_authors(previous, entry):
                    result.update(status="review", reason="title_only_duplicate", matchingIds=[paper_id])
                    continue
            entry["id"] = paper_id
            entry["alternateTitles"] = list(dict.fromkeys([*entry["alternateTitles"], previous["title"],
                                                           *previous.get("alternateTitles", [])]))
            entry["alternateTitles"] = [t for t in entry["alternateTitles"] if t != entry["title"]]
            current_urls = {source["url"] for source in entry["sourceUrls"]}
            for url in [previous.get("url"), (previous.get("publication") or {}).get("url")]:
                if secure_url(url) and url not in current_urls:
                    entry["sourceUrls"].append({"kind": "existing", "url": url, "label": "原馆藏来源"})
                    current_urls.add(url)
        imported[paper_id] = entry
        for key in paper_keys(entry):
            by_key[key].add(paper_id)
        result.update(status="updated" if matches else "added", catalogId=paper_id, access=entry["access"],
                      publicationStatus=entry["publication"]["status"])
    papers = list(imported.values())
    counts = Counter(item["status"] for item in report)
    return {"papers": papers}, {"candidates": len(candidates), "existing": len(by_id),
                                "added": counts["added"], "updated": counts["updated"],
                                "skipped": counts["skipped"], "review": counts["review"],
                                "primaryBranches": len({p["topics"][0] for p in papers}),
                                "access": dict(Counter(p["access"] for p in papers)),
                                "publicationStatus": dict(Counter(p["publication"]["status"] for p in papers)),
                                "yearBasis": dict(Counter(p["yearBasis"] for p in papers)), "items": report}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verification", type=Path, required=True, help="arXiv verification JSON keyed by unversioned ID")
    parser.add_argument("--publisher-verification", type=Path, help="Publisher verification JSON keyed by unversioned arXiv ID")
    parser.add_argument("--batch2", action="store_true", help="Review the second batch using evidence keyed by B2-xxx")
    parser.add_argument("--source-verification", type=Path, help="Batch2 non-arXiv verification JSON keyed by B2-xxx")
    parser.add_argument("--candidates", type=Path, help="Historical candidate Markdown")
    parser.add_argument("--taxonomy", type=Path, default=LIBRARY / "taxonomy.json",
                        help="Catalogue taxonomy JSON or a historical Markdown branch table")
    parser.add_argument("--report", type=Path, required=True, help="Write a review report with proposed records")
    parser.add_argument("--manifest", type=Path, help="Optionally export the proposed records as a separate review file")
    args = parser.parse_args()
    outputs = [path.resolve() for path in (args.report, args.manifest) if path is not None]
    if any(path.is_relative_to(LIBRARY.resolve()) for path in outputs):
        parser.error("write review output outside the published SurveyLibrary")
    if len(set(outputs)) != len(outputs):
        parser.error("--report and --manifest must name different files")
    legacy_candidates = "KESearch_2026_Surveys_Batch2.md" if args.batch2 else "KESearch_2026_150_Surveys.md"
    candidates_path = args.candidates or ROOT / legacy_candidates
    if not candidates_path.is_file() and args.candidates is None:
        parser.error("supply the historical Markdown with --candidates")
    base = read_json(LIBRARY / "index.json")
    if args.batch2:
        if not args.source_verification:
            parser.error("--batch2 requires --source-verification")
        candidates = read_batch2(candidates_path, args.taxonomy)
        arxiv = read_json(args.verification)
        sources = read_json(args.source_verification)
        if arxiv.keys() & sources.keys():
            parser.error("Batch2 arXiv and other verification IDs overlap")
        manifest, report = reconcile_batch2(candidates, base, arxiv | sources)
    else:
        candidates = read_candidates(candidates_path, args.taxonomy)
        publishers = read_json(args.publisher_verification) if args.publisher_verification else {}
        manifest, report = reconcile(candidates, base, read_json(args.verification), publishers)
    write_json(args.report, {**report, "proposedPapers": manifest["papers"]}, 0o600)
    if args.manifest is not None:
        write_json(args.manifest, manifest, 0o644)
    print(json.dumps({key: value for key, value in report.items() if key != "items"}))


if __name__ == "__main__":
    main()
