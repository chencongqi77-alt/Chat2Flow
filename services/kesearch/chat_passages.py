"""Retrieve current-survey Markdown passages and resolve their physical PDF citations."""
from bisect import bisect_right
from collections import Counter, defaultdict
from math import log1p
import re

from deal_survey.reader import reference_catalogue

from exploration import table_passages as _table_passages
from research_evolution import research_evolution
from survey_evidence import Sources, _terms


# Such a passage often introduces a method without repeating the problem named in the prior paragraph.
FOLLOW_ON = re.compile(r"^(?:to (?:mitigate|address|combat|overcome|alleviate|tackle|solve)|"
                       r"one (?:solution|approach)|to this end|为(?:此|解决|缓解|应对)|针对(?:上述|这一))", re.I)
CONTEXT_SENTENCE = re.compile(r"(?<=[。！？])|(?<!(?i:et al\.))(?<=[.!?])\s+(?=[A-Z\[\u3400-\u9fff])")


def _windows(text):
    """Consecutive original sentences keep their exact wording and citation markers."""
    start = 0
    boundaries = [m.end() for m in re.finditer(r"(?<=[。！？])|(?<=[.!?])\s+(?=[A-Z\[\u3400-\u9fff])", text)]
    for end in [*boundaries, len(text)]:
        if end - start <= 950:
            continue
        # Find the latest complete sentence that fits; fall back to a word break.
        while end - start > 950:
            idx = bisect_right(boundaries, start + 950)
            cut = boundaries[idx-1] if idx else 0
            if cut <= start:
                cut = max(text.rfind(" ", start + 500, start + 950),
                          text.rfind("，", start + 500, start + 950))
                cut = cut + 1 if cut >= 0 else start + 950
            yield start, text[start:cut].strip()
            start = cut
    if start < len(text):
        yield start, text[start:].strip()


def _preceding_context(block, offset, quote, markdown):
    start = block.index(quote, offset)
    prefix = block[:start].rstrip()
    if not prefix or prefix[-1] not in ".!?。！？":
        return None
    starts = [0, *(m.end() for m in CONTEXT_SENTENCE.finditer(prefix) if m.end() < len(prefix))]
    for at in starts[-2:]:
        context = prefix[at:].strip()
        if len(context) <= 480 and (markdown is None or block[at:start + len(quote)] in markdown):
            return context
    return None


class ChatPassages:
    def __init__(self, folder, reader):
        self.corpus = Sources(folder, reader)
        references = reference_catalogue(reader)
        self.works = {work["id"]: work for work in research_evolution(folder)["works"]}
        self.spans = {}
        self.block_passages = defaultdict(list)
        self.tokens = {}
        self.frequencies = Counter()
        self.follow_ons = {}
        self.predecessors = {}
        self.leads = {}
        self.preceding = {}
        previous = {}
        md_path = folder / "cloud/full.md"
        markdown = " ".join(md_path.read_text().split()) if md_path.is_file() else None
        for src, block in self.corpus.text.items():
            if block["kind"] != "text":
                continue
            for offset, part in _windows(block["text"]):
                # Older readers can have a located text layer without an exported Markdown file.
                if len(part) < 35 or (markdown is not None and part not in markdown):
                    continue
                key = self._index(src, part)
                # A continuation often says only "the method". Carry its original introduction
                # alongside the excerpt so a nearby method cannot silently inherit this result.
                if block["text"].startswith(part):
                    lead = re.split(r"(?<=[.!?。！？])\s+(?=[A-Z\u3400-\u9fff])", part, maxsplit=1)[0]
                    self.leads[src] = lead if len(lead) <= 300 else lead[:300].rsplit(" ", 1)[0]
                if offset and (context := _preceding_context(block["text"], offset, part, markdown)):
                    self.preceding[key] = context
                sid = block["sectionId"]
                prior_src = previous.get(sid)
                if (prior_src and prior_src != src and block["page"] - self.corpus.text[prior_src]["page"] in (0, 1)
                        and FOLLOW_ON.match(part) and block["text"].startswith(part)):
                    self.follow_ons[prior_src] = key
                    self.predecessors[src] = prior_src
                previous[sid] = src
        self.tables = {}
        for section, block, quote, table in _table_passages(folder, reader, markdown):
            sid = section["id"]
            src = self.corpus.add(sid, block["page"], block["block_index"], quote, "table", reader.get("pages"))
            if src:
                self.tables[self._index(src, quote)] = table
                # Bibliographies with author-year conventions often print the entire title in a cell.
                for rid, ref in references.items():
                    title = ref.get("title") or ""
                    if len(title) > 15 and title.casefold() in quote.casefold():
                        self.corpus.cites[src][rid] = [quote]
        self.passage_references = {
            key: tuple(rid for rid in self.corpus.cites.get(src, ()) if self.corpus.cited_excerpt(src, rid, quote))
            for key, (src, quote) in self.spans.items()
        }

    def _index(self, src, text):
        key = f"P{len(self.spans) + 1}"
        self.spans[key] = src, text
        self.block_passages[src].append(key)
        self.tokens[key] = _terms(text)
        self.frequencies.update(self.tokens[key])
        return key

    def search(self, terms, exclude=()):
        phrases = [re.compile(r"(?<![a-z0-9])" + re.escape(term.casefold()) + r"(?![a-z0-9])")
                   for term in dict.fromkeys(terms) if term.strip()]
        words = set().union(*(_terms(term) for term in terms))
        weights = {w: log1p(len(self.spans) / (1 + self.frequencies[w])) for w in words}
        named_works = {rid for rid, work in self.works.items()
                       if any(phrase.search(work["title"].casefold()) for phrase in phrases)}
        exclude = set(exclude)
        ranks = []
        for key, (src, quote) in self.spans.items():
            if key in exclude:
                continue
            block = self.corpus.text[src]
            sid = block["sectionId"]
            score = sum(weights[w] for w in self.tokens[key] & words)
            score += sum(4 for phrase in phrases if phrase.search(quote.casefold()))
            if score:
                if named_works.intersection(self.passage_references[key]):
                    score += 2
                ranks.append((score, key, sid))
        ranks.sort(key=lambda item: item[0], reverse=True)
        return self._select(ranks, exclude)

    def _select(self, ranks, exclude):
        if not ranks:
            return []
        threshold = .35 * ranks[0][0]
        keys = []
        by_section = Counter()
        blocks = set()
        for score, key, sid in ranks:
            src = self.spans[key][0]
            if score >= threshold and by_section[sid] < 2 and src not in blocks:
                keys.append(key)
                by_section[sid] += 1
                blocks.add(src)
            if len(keys) >= 8:
                break
        # Keep a citable remedy next to its source problem, including when the problem
        # only enters through the remaining high-scoring passages after diversification.
        candidates = keys + [key for score, key, _ in ranks if score >= threshold]
        selected = []
        adjacency_budget = 2
        for key in candidates:
            if len(selected) >= 12:
                break
            if key in selected:
                continue
            selected.append(key)
            src = self.spans[key][0]
            prior_keys = self.block_passages.get(self.predecessors.get(src), [])
            for neighbor in (self.follow_ons.get(src), *prior_keys[:1]):
                if len(selected) >= 12 or adjacency_budget == 0:
                    break
                if neighbor and neighbor not in selected and neighbor not in exclude:
                    selected.append(neighbor)
                    adjacency_budget -= 1
        return selected

    def context(self, key):
        src, quote = self.spans[key]
        lead = self.leads.get(src)
        context = {"sourceLead": lead} if lead and not quote.startswith(lead) else {}
        if preceding := self.preceding.get(key):
            context["sourceContext"] = preceding
        return context
