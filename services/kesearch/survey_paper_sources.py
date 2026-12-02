"""Read verified abstracts and page-grounded excerpts of papers cited in a survey."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from html.parser import HTMLParser
from io import BytesIO
from http.client import HTTPException
import json
import re
import time
import unicodedata
from urllib.parse import parse_qs, quote, unquote, urlsplit
from urllib.request import Request

from pypdf import PdfReader

from deal_survey.citation_identity import title_identity_key
from deal_survey.mineru_pdf import _write_json
from deal_survey.paper_links import fetch_bounded
from deal_survey.reader import ARXIV_ID, DOI


def _paper_urls(ref):
    """Build endpoints only from supported scholarly identifiers, never follow arbitrary redirects."""
    if ref.get("link_kind") == "resource":
        return []
    candidates = []
    for url in (ref.get("url"), *(ref.get("alternate_urls") or [])):
        if not isinstance(url, str) or len(url) > 1000:
            continue
        try:
            parsed = urlsplit(url)
            host = parsed.hostname
        except ValueError:
            continue
        path = unquote(parsed.path).strip("/")
        if parsed.scheme not in ("http", "https") or not host:
            continue
        if host in ("doi.org", "dx.doi.org") and DOI.fullmatch(path):
            doi = path.lower()
            if doi.startswith("10.18653/v1/"):
                acl_id = path.split("/", 2)[-1]
                # ACL uses uppercase legacy collection prefixes and lowercase year-based identifiers.
                acl_id = acl_id.upper() if re.fullmatch(r"[a-z]\d\d-\d+", acl_id, re.I) else acl_id.lower()
                if re.fullmatch(r"[a-z\d.\-]+", acl_id, re.I):
                    candidates.append("https://aclanthology.org/" + acl_id + "/")
            arxiv = re.fullmatch(rf"10\.48550/arxiv\.({ARXIV_ID})", doi, re.I)
            if arxiv:
                candidates.append("https://arxiv.org/abs/" + arxiv[1])
            candidates.append("https://api.crossref.org/works/" + quote(doi, safe="/():;-._"))
        elif host in ("arxiv.org", "www.arxiv.org", "export.arxiv.org"):
            match = re.fullmatch(rf"(?:abs|pdf|html)/({ARXIV_ID})(?:\.pdf)?", path, re.I)
            if match:
                candidates.append("https://arxiv.org/abs/" + match[1])
        elif host in ("aclanthology.org", "www.aclanthology.org"):
            acl_id = path.removesuffix(".pdf")
            if re.fullmatch(r"(?:[a-z]\d\d-\d+|\d{4}\.[a-z\d.-]+\.\d+)", acl_id, re.I):
                candidates.append("https://aclanthology.org/" + acl_id + "/")
        elif host == "proceedings.mlr.press" and re.fullmatch(r"v\d+/[a-zA-Z\d\-]+\.html", path):
            candidates.append("https://proceedings.mlr.press/" + path)
        elif host == "openreview.net" and path in ("forum", "pdf"):
            ident = parse_qs(parsed.query).get("id", [""])[0]
            if re.fullmatch(r"[\w\-]{3,50}", ident, re.ASCII):
                candidates.extend("https://" + api + ".openreview.net/notes?id=" + ident for api in ("api2", "api"))
    return list(dict.fromkeys(candidates))


def paper_link_signature(row):
    urls = _paper_urls(row)
    title = title_identity_key(row.get("title") or "")
    if not title or not urls:
        return ""
    key = json.dumps([2, title, urls], ensure_ascii=False)
    return sha256(key.encode()).hexdigest()


class _AbstractParser(HTMLParser):
    """Only collect an identified abstract and structured title, excluding surrounding page text."""
    void_tags = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
                 "param", "source", "track", "wbr"}

    def __init__(self, fragment=False):
        super().__init__()
        self.meta = {}
        self.parts = []
        self.stack = []
        self.fragment = fragment

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "meta":
            name = (a.get("name") or a.get("property") or "").lower()
            self.meta.setdefault(name, a.get("content") or "")
        if tag in self.void_tags:
            if tag == "br" and self.stack and self.stack[-1][1]:
                self.parts.append(" ")
            return
        classes = (a.get("class") or "").lower().split()
        is_abstract = a.get("id") == "abstract" or "acl-abstract" in classes or (
            tag == "blockquote" and "abstract" in classes)
        take = self.stack[-1][1] if self.stack else self.fragment
        take = (take or is_abstract) and tag not in ("h2", "h3", "h4", "h5", "script", "style", "jats:title", "title")
        if tag == "p" and take:
            self.parts.append(" ")
        self.stack.append((tag, take))

    def handle_endtag(self, tag):
        if tag in self.void_tags:
            return
        for pos in range(len(self.stack) - 1, -1, -1):
            if self.stack[pos][0] == tag:
                del self.stack[pos:]
                break

    def handle_data(self, data):
        take = self.stack[-1][1] if self.stack else self.fragment
        if take:
            self.parts.append(data)

    def abstract(self):
        raw = self.meta.get("citation_abstract") or "".join(self.parts)
        return re.sub(r"^\s*Abstract\s*:\s*", "", raw, flags=re.I)


def _retrieve(url):
    headers = {"User-Agent": "Chat2Flow-SurveyReader/1.0"}
    raw = fetch_bounded(Request(url, headers=headers), timeout=6, limit=2_000_000)
    if url.startswith("https://api.crossref.org/"):
        row = json.loads(raw)["message"]
        doi = unquote(url.split("/works/", 1)[1])
        if row.get("DOI", "").lower() != doi or not row.get("abstract") or not row.get("title"):
            return None
        parser = _AbstractParser(fragment=True)
        parser.feed(row["abstract"])
        title = row["title"][0]
        subtitle = next(iter(row.get("subtitle") or []), "")
        titles = [title, title + ": " + subtitle, title + " " + subtitle] if subtitle else [title]
        return titles, parser.abstract(), "https://doi.org/" + doi
    if ".openreview.net/notes?" in url:
        ident = url.split("id=", 1)[1]
        note = next((n for n in json.loads(raw).get("notes", []) if n.get("id") == ident), None)
        if not note:
            return None
        content = note["content"]
        def value(key):
            field = content.get(key)
            return field.get("value") if isinstance(field, dict) else field
        return [value("title")], value("abstract"), "https://openreview.net/forum?id=" + ident
    parser = _AbstractParser()
    parser.feed(raw.decode("utf-8"))
    return [parser.meta.get("citation_title")], parser.abstract(), url


def _pdf_url(source):
    url = source["url"]
    if url.startswith("https://aclanthology.org/"):
        return url.rstrip("/") + ".pdf"
    if url.startswith("https://arxiv.org/abs/"):
        return url.replace("/abs/", "/pdf/")
    if url.startswith("https://proceedings.mlr.press/"):
        stem = url.rsplit("/", 1)[-1].removesuffix(".html")
        return url.removesuffix(".html") + "/" + stem + ".pdf"
    return None


def _plain_pdf(text):
    text = unicodedata.normalize("NFKC", text)
    text = re.sub(r"(?<=[a-z])-\n(?=[a-z])", "", text)
    return " ".join(text.split())


_END_MATTER = re.compile(r"^\s*(?:\d+[.)]?\s+)?(?:references|bibliography|acknowledg[e]?ments)\s*$", re.I | re.M)
_DETAIL = re.compile(r"\b(?:we (?:use|train|evaluate|observe|find|compare|measure|sample|filter|construct|remove)|"
                     r"(?:results?|experiments?) (?:show|suggest|indicate)|higher|lower|fewer|"
                     r"(?:outperform|improv|reduc|increas|deduplicat|annotat|randomly sampl)\w*)\b", re.I)
_TERM = re.compile(r"[a-z]{4,}", re.I)
_STOP = set("that with which this from have these been when into than they more their also such were paper".split())


def _keywords(text):
    return set(_TERM.findall(text.lower())) - _STOP


def _body_passages(reader, source, url):
    pages = reader.pages
    if len(pages) < 2:
        return []
    first = _plain_pdf(pages[0].extract_text() or "")
    if title_identity_key(source["title"]) not in title_identity_key(first[:12000]):
        return []
    candidates = []
    subject = _keywords(source["title"])
    abstract_sentences = [_keywords(s) for s in re.split(r"(?<=[.!?])\s+", source["text"])]
    # The first page contains the abstract. Later pages contain bibliographies and appendices.
    for index in range(1, min(len(pages), 9)):
        raw = pages[index].extract_text() or ""
        stop = _END_MATTER.search(raw)
        page = _plain_pdf(raw[:stop.start()] if stop else raw)
        for match in re.finditer(r"(?<=[.!?])\s+([A-Z][^!?]*?[.!?])(?=\s+[A-Z(]|$)", page):
            sentence = match[1]
            terms = _keywords(sentence)
            if not 65 <= len(sentence) <= 460 or len(terms) < 8:
                continue
            if re.search(r"\.\s+\d+(?:\.\d+)*\s+[A-Z]|[a-z]-\s+\d|[a-z]\d+[A-Z]", sentence):
                continue  # A PDF heading or footnote interrupted the sentence.
            if re.search(r"/uni\d|https?://|\b(?:figure|table)\s+\d+:|\b(?:et al\.?,?\s*\d{4}.*){2}", sentence, re.I):
                continue
            if sum(c.isalpha() for c in sentence) < len(sentence) * .65:
                continue
            if any(len(terms & other) >= .8 * len(terms) for other in abstract_sentences):
                continue
            markers = len(_DETAIL.findall(sentence))
            if not markers:
                continue
            score = 2 * min(markers, 3) + min(3, len(terms & subject)) + int(bool(re.search(r"\d%|\d+ times", sentence)))
            candidates.append((score, index + 1, sentence, terms))
        if stop:
            break
    passages, seen = [], []
    for _, number, sentence, terms in sorted(candidates, key=lambda c: -c[0]):
        if any(number == page or len(terms & prev) > .6 * len(terms | prev) for page, prev in seen):
            continue
        passages.append({"kind": "fulltext", "text": sentence, "page": number, "url": f"{url}#page={number}"})
        seen.append((number, terms))
        if len(passages) == 3:
            break
    return passages


def _attach_body(source):
    url = _pdf_url(source)
    if not url:
        return source
    try:
        data = fetch_bounded(Request(url, headers={"User-Agent": "Chat2Flow-SurveyReader/1.0"}),
                             timeout=8, limit=8 * 1024 * 1024)
        if data.startswith(b"%PDF-"):
            passages = _body_passages(PdfReader(BytesIO(data)), source, url)
            if passages:
                return dict(source, passages=passages)
    except Exception:
        # Some official landing pages serve blocked, oversized, scanned or malformed PDFs.
        pass
    return source


def _title_matches(row, title):
    if not isinstance(title, str):
        return False
    expected = row["title"]
    if title_identity_key(title) == title_identity_key(expected):
        return True
    # MinerU sometimes includes the venue / identifier in its title. Only remove explicit
    # bibliographic suffixes; a title which merely looks similar cannot identify a paper.
    without_venue = re.split(r"\.\s+In\s+|\s+(?:CoRR|arXiv preprint)\s+abs/", expected, maxsplit=1, flags=re.I)[0]
    return len(title) >= 20 and title_identity_key(title) == title_identity_key(without_venue)


def _read_one(folder, row):
    sig = paper_link_signature(row)
    if not sig or not row.get("id"):
        return None
    path = folder / (sig + ".json")
    source = None
    try:
        cached = json.loads(path.read_text())
        if cached.get("signature") == sig:
            source = cached["source"]
            checked = cached.get("pdfVersion") == 2 and (source.get("passages") or time.time() - cached.get("pdfCheckedAt", 0) < 86400)
            if checked or not _pdf_url(source):
                return dict(source, referenceId=row["id"])
    except (OSError, KeyError, AttributeError, ValueError):
        pass
    if not source:
        for url in _paper_urls(row):
            try:
                result = _retrieve(url)
                if not result:
                    continue
                titles, abstract, source_url = result
                matched_title = next((t for t in titles if _title_matches(row, t)), None)
                if not matched_title or not isinstance(abstract, str):
                    continue
                text = " ".join(abstract.split())
                if 60 <= len(text) <= 25000:
                    source = {"title": matched_title, "url": source_url, "kind": "abstract", "text": text}
                    break
            except (OSError, HTTPException, AttributeError, IndexError, KeyError, TypeError, ValueError):
                continue
    if not source:
        return None
    source.pop("passages", None)
    source = _attach_body(source)
    _write_json(path, {"signature": sig, "source": source, "pdfCheckedAt": time.time(), "pdfVersion": 2})
    return dict(source, referenceId=row["id"])


def read_paper_sources(folder, references):
    """Return the authored abstract and verified body excerpts indexed by reader reference ID."""
    refs = {ref["id"]: ref for ref in references if ref.get("id") and paper_link_signature(ref)}
    if not refs:
        return {}
    cache = folder / "survey-paper-sources"
    cache.mkdir(exist_ok=True)
    with ThreadPoolExecutor(max_workers=min(len(refs), 5)) as pool:
        sources = pool.map(lambda row: _read_one(cache, row), refs.values())
        return {item["referenceId"]: item for item in sources if item}
