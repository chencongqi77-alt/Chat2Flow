"""Index source passages, sections and physical-page evidence for a single survey."""
from collections import defaultdict
from itertools import pairwise
import re
from deal_survey.citations import MATH_OR_CODE, NUMERIC, REF_HEADING, YEAR_TOKEN, _author_calls, _author_info, _key as author_key, _number_values
from deal_survey.reader import reference_catalogue
from exploration import document_manifest
from reference_metadata import printed_number
from resource_links import resource_reference_ids
from survey_figure import ORGANIZATION

TAXONOMY = re.compile(r"taxonom|categori[sz]|classif(?:ication|ying)|technolog(?:y|ical) tree|technical tree|"
                      r"family tree|hierarch(?:y|ical)|taxonomy|分类|分类体系|技术树|分类框架", re.I)


NONCONTENT = re.compile(r"acknowledg|author biographies|ACM Reference Format|corresponding author|contents$|致谢|作者简历|^目录$", re.I)


NUMBERING = re.compile(r"^\s*(?:(?:\d+(?:\.\d+)*|[IVXLCDM]+|[A-Z])[.):]?\s+)")


STOP = set("a an and or as at by for from in into of on the to with using based this that their these methods method models model research".split())


def _clean(value):
    return " ".join(value.split()) if isinstance(value, str) else ""


def _without_section(label):
    return re.sub(r"\s*[（(]\s*§\s*\d+(?:\.\d+)*\s*[)）]", "", label)


def _key(label):
    return re.sub(r"[^\w\u3400-\u9fff]", "", _without_section(label).casefold())


def _terms(label):
    latin = {w.rstrip("s") for w in re.findall(r"[a-z][a-z0-9]+", label.casefold()) if w not in STOP}
    for run in re.findall(r"[\u3400-\u9fff]+", label):
        latin.update(run[i:i+2] for i in range(max(1, len(run)-1)))
    return latin


def _similarity(label, text):
    wanted = _terms(label)
    if not wanted:
        return 0
    return len(wanted & _terms(text)) / len(wanted)


def _word_span(text, start, end):
    # Keep physical evidence verbatim even when a character budget cuts an English word.
    original = text[start:end]
    while 0 < start < end and text[start - 1:start + 1].isascii() and text[start - 1:start + 1].isalnum():
        start += 1
    while start < end < len(text) and text[end - 1:end + 1].isascii() and text[end - 1:end + 1].isalnum():
        end -= 1
    return text[start:end].strip() or original.strip()


def _excerpt(text, label="", limit=540):
    """Use a contiguous span, including the sentences around the concept name."""
    if len(text) <= limit:
        return text
    at = text.casefold().find(label.casefold()) if label else 0
    start = max(0, at - limit // 4)
    if start:
        end = re.search(r"[。！？]|[.!?]\s+", text[start:max(start, at)])
        if end:
            start += end.end()
    span = _word_span(text, start, min(start + limit, len(text)))
    ends = list(re.finditer(r"[。！？]|[.!?](?=\s|$)", span))
    if ends and ends[-1].end() > len(span)//2:
        span = span[:ends[-1].end()]
    return span.strip()


class Sources:
    """Paper IDs are usable only with a quote already matched in this very block."""
    def __init__(self, folder, reader):
        self.text = {}
        self.by_section = defaultdict(list)
        self.cites = defaultdict(dict)
        self.images = {}
        self.figures = []
        self.organization = {}
        self.headings = {}
        self.sections = {}
        self.toc_chapters, self.toc_scope = _toc_chapters(reader.get("sections", []))
        catalogue = reference_catalogue(reader)
        resources = resource_reference_ids(catalogue)
        self.numbers = {rid: printed_number(ref) for rid, ref in catalogue.items()}
        self.author_year = {}
        self.author_ids = defaultdict(set)
        for ref in catalogue.values():
            surname, year, _, _ = _author_info(ref.get("entry") or "")
            if surname and year:
                self.author_year[ref["id"]] = (surname, year)
                self.author_ids[surname, year].add(ref["id"])
        self._locations = defaultdict(list)
        for section in reader.get("sections", []):
            sid = section["id"]
            heading = _clean(section.get("title"))
            if REF_HEADING.fullmatch(heading) or NONCONTENT.search(heading):
                continue
            self.headings[sid] = NUMBERING.sub("", heading)
            self.sections[sid] = section
            for block in section.get("blocks", []):
                if block.get("bibliography_ids") or block.get("kind") == "ref_text":
                    continue
                kind = "text"
                if block.get("type") == "figure":
                    kind = "table" if block.get("kind") == "table" else "figure"
                elif block.get("type") != "text":
                    continue
                src = self.add(sid, block.get("page"), block.get("block_index"),
                               block.get("caption") or block.get("text"), kind, reader.get("pages"))
                if src and kind != "text" and (TAXONOMY.search(self.text[src]["text"]) or
                                               _overview_caption(self.text[src]["text"]) or
                                               ORGANIZATION.search(self.text[src]["text"])):
                    self.figures.append(self.text[src])
                    name = (block.get("src") or "").rsplit("/", 1)[-1]
                    if re.fullmatch(r"[a-f0-9]{64}\.(?:png|jpe?g|webp)", name):
                        self.images[src] = folder / "assets" / name
        # Recover individual author table rows with column names and row-local references.
        if (folder / "reading/survey.json").is_file() and (folder / "cloud/result.zip").is_file():
            manifest = document_manifest(folder)
            tables = {n["id"]: n for n in manifest["figures"] if n["kind"] == "table"}
            for row in manifest["taxonomy"]["nodes"]:
                if row["type"] != "author-row":
                    continue
                table = tables[row["id"].rsplit("-row-", 1)[0]]
                src = self.add(table["sectionId"], row["page"], row["blockIndex"], row["evidence"], "table", reader.get("pages"))
                if src:
                    for rid in row["referenceIds"]:
                        if rid not in resources:
                            self.cites[src].setdefault(rid, []).append(self.text[src]["text"])
        for sid, section in self.sections.items():
            for ref in section.get("references", []):
                if not ref.get("id") or ref["id"] in resources or ref.get("link_kind") == "resource":
                    continue
                if self.numbers.get(ref["id"]) is None:
                    self.numbers[ref["id"]] = printed_number(ref)
                for q in ref.get("quotes", []):
                    quote = _clean(q.get("text"))
                    if not quote:
                        continue
                    for src in self._locations.get((sid, q.get("page"), q.get("block_index")), ()):
                        if quote in self.text[src]["text"]:
                            self.cites[src].setdefault(ref["id"], []).append(quote)

    def add(self, sid, page, index, text, kind, pages):
        quote = _clean(text)
        if (not quote or type(page) is not int or page < 1 or (pages and page > pages)
                or type(index) is not int or index < 0):
            return None
        src = "s" + str(len(self.text))
        self.text[src] = {"sectionId": sid, "page": page, "blockIndex": index, "text": quote, "kind": kind}
        self.by_section[sid].append(src)
        self._locations[sid, page, index].append(src)
        return src

    def papers(self, label, sources):
        found = {}
        for src in sources:
            for rid, quotes in self.cites.get(src, {}).items():
                for quote in quotes:
                    # A nearby citation about a different topic does not establish an attribution.
                    score = _similarity(label, quote)
                    if score < 0.66 or len(quote) > 1400:
                        continue
                    markers = list(re.finditer(r"\[[\d,;\s–—-]+\]", quote))
                    if any(re.search(r"\w", quote[a.end():b.start()]) for a, b in zip(markers, markers[1:])):
                        continue
                    rank = (int(label.casefold() in quote.casefold()), score, -len(quote))
                    if rid not in found or rank > found[rid][0]:
                        found[rid] = (rank, {"referenceId": rid, "evidence": dict(self.text[src], text=quote)})
        return [paper for _, paper in sorted(found.values(), key=lambda item: item[0], reverse=True)[:4]]

    def cited_excerpt(self, src, rid, quote):
        """A shortened citation must retain the marker for this exact bibliography entry."""
        if not 8 <= len(quote) <= 1400 or quote not in self.text[src]["text"]:
            return None
        known = self.cites.get(src, {}).get(rid, ())
        whole = next((q for q in known if q in quote), None)
        if whole:
            return whole
        if not any(quote in q for q in known):
            return None
        return quote if self.has_marker(rid, quote) else None

    def has_marker(self, rid, quote):
        visible = MATH_OR_CODE.sub(" ", quote).translate(str.maketrans("［］，；", "[],;"))
        visible = re.sub(r"[\u3400-\u9fff](?=\[\d)", " ", visible)
        number = self.numbers.get(rid)
        if any(number in _number_values(m) for m in NUMERIC.finditer(visible)):
            return True
        key = self.author_year.get(rid)
        if key and len(self.author_ids[key]) == 1:
            for _, _, m in _author_calls(visible):
                if author_key(m["author"]) == key[0] and key[1] in YEAR_TOKEN.findall(m["years"]):
                    return True
        return False


def _toc_chapters(sections):
    # Some long PDFs drop chapter numbers from body headings while preserving
    # them in the printed contents. Match only whole titles to a unique chapter.
    numbered_titles = defaultdict(set)
    bibliography = set()
    for section in sections:
        if not re.fullmatch(r"(?:table of )?contents|目录", _clean(section.get("title")), re.I):
            continue
        for block in section.get("blocks", []):
            for line in (block.get("text") or "").splitlines():
                match = re.fullmatch(r"\s*(\d{1,3})[.)]?\s+(.+?)\s+\d{1,4}\s*", line)
                if match:
                    numbered_titles[_key(match[2])].add(int(match[1]))
                else:
                    terminal = re.fullmatch(r"\s*(.*?)\s+\d{1,4}\s*", line)
                    if terminal and REF_HEADING.fullmatch(terminal[1].rstrip(" .…·")):
                        bibliography.add(_key(terminal[1]))
    if not numbered_titles:
        return {}, set()
    after_last = max(max(numbers) for numbers in numbered_titles.values()) + 1
    for key in bibliography:
        numbered_titles[key].add(after_last)
    candidates = defaultdict(list)
    for s in sections:
        numbers = numbered_titles.get(_key(_clean(s.get("title"))), ())
        if len(numbers) == 1:
            candidates[next(iter(numbers))].append(s["id"])
    anchors = {ids[0]: number for number, ids in candidates.items() if len(ids) == 1}
    consecutive = {sid for (sid, n), (_, following) in pairwise(anchors.items()) if following == n + 1}
    # Work in the full reader order so a matched bibliography closes the range
    # even though bibliography blocks never enter the evidence corpus.
    inside, scope = False, set()
    for section in sections:
        sid = section["id"]
        if sid in anchors:
            inside = sid in consecutive
        if inside:
            scope.add(sid)
    return anchors, scope


def _overview_caption(text):
    return bool(re.search(
        r"(?:taxonom\w*|categor\w*|classif\w*|structure|overview)"
        r"\s+(?:of|for)\s+(?:this|our|the present)\s+(?:survey|paper|review|article)\b(?![’']s)|"
        r"(?:本综述|全文|本文)(?:的|所用的)?(?:总体|整体)?(?:分类(?!器|算法|模型|任务|方法)|框架|结构)",
        _clean(text), re.I))


def _distinct_heading(matches):
    # Review notes can repeat their own printed parent. Publication folds that
    # duplicate; it must not make the chapter ambiguous while placing citations.
    labels = {n["id"]: _key(n["label"]) for n in matches}
    candidates = [n for n in matches if labels.get(n["parentId"]) != labels[n["id"]]]
    return candidates[0] if len(candidates) == 1 else None
