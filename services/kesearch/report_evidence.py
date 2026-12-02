"""Retrieve current-survey Markdown passages and resolve their physical PDF citations."""
from bisect import bisect_right
from collections import Counter, defaultdict
from math import log1p
import json
import re

from deal_survey.reader import reference_catalogue
from deal_survey.server import RequestError

from exploration import table_passages as _table_passages
from research_evolution import research_evolution
from survey_map import Sources, _terms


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


class SurveyMaterial:
    def __init__(self, folder, survey_map):
        reader = json.loads((folder / "reader.json").read_text())
        self.title = reader["title"]
        self.document_id = folder.name
        self.corpus = Sources(folder, reader)
        self.references = reference_catalogue(reader)
        self.works = {work["id"]: work for work in research_evolution(folder)["works"]}
        self.nodes = {n["id"]: n for n in survey_map.get("nodes", []) if n.get("evidence")}
        self.headings = {sid: s["title"] for sid, s in self.corpus.sections.items()}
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
                self.headings.setdefault(sid, section["title"])
                self.tables[self._index(src, quote)] = table
                # Bibliographies with author-year conventions often print the entire title in a cell.
                for rid, ref in self.references.items():
                    title = ref.get("title") or ""
                    if len(title) > 15 and title.casefold() in quote.casefold():
                        self.corpus.cites[src][rid] = [quote]
        if not self.spans:
            raise RequestError(409, "这篇综述缺少可以定位的正文，请重新解析后生成报告。")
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

    def navigation(self):
        return {"survey": self.title, "concepts": [
            {"id": node["id"], "label": node["label"], "parent": node.get("parentId"),
             "relation": node.get("relation"), "sections": sorted({e["sectionId"] for e in node["evidence"]
                                                                  if e.get("sectionId") in self.headings})}
            for node in list(self.nodes.values())[:140]],
            "headings": dict(list(self.headings.items())[:240])}

    def search(self, question, exclude=()):
        phrases = [re.compile(r"(?<![a-z0-9])" + re.escape(term.casefold()) + r"(?![a-z0-9])")
                   for term in dict.fromkeys(question["terms"]) if term.strip()]
        words = set().union(*(_terms(term) for term in question["terms"]))
        weights = {w: log1p(len(self.spans) / (1 + self.frequencies[w])) for w in words}
        nodes = [self.nodes[nid] for nid in question["nodes"] if nid in self.nodes]
        hints = defaultdict(list)
        sections = set()
        for node in nodes:
            for item in node["evidence"]:
                sid = item.get("sectionId")
                sections.add(sid)
                if item.get("text"):
                    hints[sid, item.get("page"), item.get("blockIndex")].append(" ".join(item["text"].split()))
        mapped_works = {paper.get("referenceId") for node in nodes for paper in node.get("papers", [])}
        # The timeline supplies candidate references. Only their occurrences in the same source
        # span can influence retrieval or be attached to a card.
        since, until = question.get("since"), question.get("until")
        dated_query = since is not None or until is not None
        dated = {rid for rid, work in self.works.items()
                 if (since is None or work["year"] >= since) and (until is None or work["year"] <= until)}
        relevant_works = {rid for rid, work in self.works.items()
                          if rid in dated and (rid in mapped_works or
                                               any(p.search(work["title"].casefold()) for p in phrases))}
        exclude = set(exclude)
        ranks = []
        for key, (src, quote) in self.spans.items():
            if key in exclude:
                continue
            block = self.corpus.text[src]
            sid = block["sectionId"]
            locator = sid, block["page"], block["blockIndex"]
            anchored = any(len(text) >= 35 and (text in quote or quote in text) for text in hints.get(locator, ()))
            references = self.passage_references[key]
            timeline_match = relevant_works.intersection(references)
            timeline_anchor = bool(timeline_match and (dated_query or mapped_works.intersection(references)))
            score = sum(weights[w] for w in self.tokens[key] & words)
            score += sum(4 for phrase in phrases if phrase.search(quote.casefold()))
            if not (score or anchored or timeline_anchor):
                continue
            score += 4 * anchored + 2 * bool(timeline_match)
            if sid in sections:
                score *= 1.25
            if dated_query and dated.intersection(references):
                score *= 1.35
            ranks.append((score, key, sid, anchored or timeline_anchor))
        ranks.sort(key=lambda item: item[0], reverse=True)
        return self._select(ranks, exclude)

    def _select(self, ranks, exclude):
        if not ranks:
            return []
        threshold = .35 * ranks[0][0]
        keys = []
        by_section = Counter()
        blocks = set()
        for score, key, sid, anchored in ranks:
            src = self.spans[key][0]
            if (score >= threshold or anchored) and by_section[sid] < 2 and src not in blocks:
                keys.append(key)
                by_section[sid] += 1
                blocks.add(src)
            if len(keys) >= 8:
                break
        # Keep a citable remedy next to its source problem, including when the problem
        # only enters through the remaining high-scoring passages after diversification.
        candidates = keys + [key for score, key, _, _ in ranks if score >= threshold]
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

    def context(self, src, quote, key=None):
        lead = self.leads.get(src)
        context = {"sourceLead": lead} if lead and not quote.startswith(lead) else {}
        if preceding := self.preceding.get(key):
            context["sourceContext"] = preceding
        return context

    def passage(self, key):
        src, quote = self.spans[key]
        block = self.corpus.text[src]
        excerpt = {"id": key, "heading": self.headings[block["sectionId"]], "sectionId": block["sectionId"],
                   "page": block["page"], "blockIndex": block["blockIndex"], "text": quote,
                   "papers": self._papers(key), **self.context(src, quote, key)}
        if following := self.follow_ons.get(src):
            excerpt["followingPassage"] = following
        if prior := self.predecessors.get(src):
            excerpt["priorPassages"] = self.block_passages[prior][:4]
        if key in self.tables:
            excerpt.update({k: v for k, v in self.tables[key].items() if k != "sourceRow"})
        return excerpt

    def _papers(self, key):
        papers = []
        for rid in self.passage_references[key]:
            ref = self.references.get(rid, {})
            paper = {"id": rid, "title": ref.get("title") or ref.get("entry") or rid}
            if rid in self.works:
                paper["year"] = self.works[rid]["year"]
            papers.append(paper)
        return papers

    def card(self, key, claim, question_ids):
        src, quote = self.spans[key]
        block = self.corpus.text[src]
        return {"documentId": self.document_id, "sectionId": block["sectionId"],
                "sectionTitle": self.headings[block["sectionId"]], "page": block["page"],
                "blockIndex": block["blockIndex"], "quote": quote, "claim": claim, **self.context(src, quote, key),
                "questionIds": question_ids, "papers": self._papers(key),
                **({"table": self.tables[key]} if key in self.tables else {})}
