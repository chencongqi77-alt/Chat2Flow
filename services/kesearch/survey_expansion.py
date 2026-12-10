"""Complete the reference column of a survey taxonomy and read evidence for individual studies."""
from collections import Counter, defaultdict
from contextvars import copy_context
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import logging
import re
from time import sleep
from urllib.error import HTTPError, URLError

from deal_survey.citations import (NARRATIVE, NUMERIC, YEAR_TOKEN, _author_calls, _author_info,
                                  _key as author_key, _number_values)
from deal_survey.mineru_pdf import _write_json
import aliyun
from exploration import table_passages
from reference_sources import resolved_reference_catalogue
from reference_metadata import printed_number, publication_year, unique_printed_numbers
from survey_branches import literature_branches
from survey_figure import _author_index, _printed_reference
from survey_evidence import Sources, _terms
from survey_map import INLINE, _ask, _indexed_passages, _key, _section_label, _valid_label
from survey_paper_sources import paper_link_signature, read_paper_sources


READING_VERSION = 3
BATCH_SIZE = 8
RELATIONS = {"方法", "机制", "研究发现", "评测设计", "局限"}
READ_PAPERS = """Read each primary paper in light of the survey's specific reasons for citing it.
Select the one survey placement best supported by both the citation and the primary source.
Read the survey's citation role carefully. Exclude works used only as a baseline, generator of a
dataset, implementation tool or background citation. A method described by a cited paper is not a
finding about the parent's research question merely because another study used that method. When
the survey names a system or dataset next to a citation and the primary paper describes a different
one, skip that placement even if their names resemble each other.
Sentence IDs beginning p0 are from its abstract. When full-text sentences (p1, p2, ...) are supplied,
select at least one specific experimental result, design choice or limitation from those full-text
sentences whenever relevant. A complementary insight can use the abstract. If the paper was placed
by a figure only, its short branch name is sufficient context; use primary evidence to explain the
particular study's contribution to that branch.
For each paper identify one concrete, substantive method, measured finding, benchmark design or
limitation that adds information to that placement. A second distinct detail is welcome for a rich paper.
Do not just restate the parent or rename the paper. A title, broad topic, or statement of motivation
alone is insufficient. Read the study, decide which contribution best explains its placement, then
select a short contiguous phrase from ONE specific source sentence for the card label. Copy that
phrase, using the paper's language and original words in order. Select 3-9 words, under 85 characters.
Choose a meaningful phrase that stands alone (method, measured outcome or evaluation setting).
Avoid pronouns such as "it" or "the same" in place of the actual phenomenon.
Prefer e.g. "emit memorized text ten times less frequently" IF these words occur in that source.
Do not combine words from different sentences. The label's words and any number, units or
direction must be supported by its selected sentence. A placement with a subtopic must support
the finer subject. When the paper has no relevant new insight, put the ID in skipped. If existingConcepts are provided, look for new details distinct from those. Match the insight to that narrower subject as well.
Return JSON {"concepts":[{"paper":"ref-...","bridge":0,"sentence":"p0.2","label":"...",
"relation":"方法"}],"skipped":["ref-with-no-relevant-evidence"]}. Choose one of 方法, 机制, 研究发现, 评测设计, 局限.
Use one valid bridge number and sentence ID for each claim."""


def _inline_subject(passage):
    heading = INLINE.match(passage)
    if heading and _valid_label(heading[2]) and len(heading[2].split()) <= 8:
        return heading[2].strip(), bool(heading[1])
    return None, False


def _heading_index(corpus, nodes):
    labels = defaultdict(list)
    # Standard acronym expansions must also be printed in this very survey.
    text = " ".join(ev["text"] for ev in corpus.text.values() if ev["kind"] == "text")
    for node in nodes:
        label = node["label"]
        variants = {label}
        for acronym in re.findall(r"\b[A-Z]{2,8}\b", label):
            words = r"[\s-]+".join(re.escape(letter) + r"[a-zA-Z]*" for letter in acronym)
            found = re.search(r"\b(" + words + r")\s*\(" + acronym + r"\)", text, re.I)
            if found:
                variants.add(label.replace(acronym, found[1]))
        for key in {_key(name) for name in variants}:
            labels[key].append(node)
    return labels


def _distinct_heading(matches):
    # Review notes can repeat their own printed parent. Publication folds that
    # duplicate; it must not make the chapter ambiguous while placing citations.
    labels = {n["id"]: _key(n["label"]) for n in matches}
    candidates = [n for n in matches if labels.get(n["parentId"]) != labels[n["id"]]]
    return candidates[0] if len(candidates) == 1 else None


def _heading_node(label, labels, sid, repeated):
    key = _key(label)
    matches = labels.get(key, [])
    if not matches and len(key) > 8:
        # The PDF text layer can drop doubled letters on extraction.
        folded = re.sub(r"([a-z])\1+", r"\1", key)
        matches = [node for word, group in labels.items() if re.sub(r"([a-z])\1+", r"\1", word) == folded
                   for node in group]
    if sid is not None and (len(matches) > 1 or key in repeated):
        # Identical leaf titles in different chapters need a local body anchor.
        # This also applies when the tree budget kept only one of those leaves.
        matches = [n for n in matches if any(e["kind"] == "text" and e["sectionId"] == sid for e in n["evidence"])]
    return _distinct_heading(matches)


STUDY_ROLE = re.compile(
    r"\b(?:propos|introduc|develop|experiment|empirical|demonstrat|evaluat|investigat|"
    r"correlat|annotat|fine-tun|measur|identif|reveal|hypothesi|determin|analy[sz]|assess|test|"
    r"mitigat|show|improv|observ|outperform|validat|attribute|suggest|found|find|introduc|influenc|"
    r"detect|estimat|extend|build|construct|advocat|employ|leverag|creat|compris|offer|formulat|yield)\w*|"
    r"提出|构建|发现|实验证明|表明|评估|测量|验证", re.I)
WEAK_TERMS = {"type", "approach", "stage", "data", "large", "language", "new", "knowledge", "method", "studie"}
BACKGROUND = re.compile(
    r"\b(?:constitutes? (?:the |a )?foundational|licensing restrictions|(?:copyright|licensing) laws?"
    r"|(?:only )?accessible (?:via|through)|(?:predominantly|typically) trained on (?:extensive|large)"
    r"|(?:are|is) publicly available (?:at|under)|for (?:an? )?(?:introduction|overview|survey) (?:see|of))\b",
    re.I)


# Semicolons inside (Smith et al., 2023; Chen et al., 2024) separate authors, not claims.
_CITATION_CLAUSE = re.compile(r"[;；](?![^()（）]*[)）])|[。！？]|,\s+(?=whereas\b|while\b|but\b|however\b|in contrast\b)", re.I)
_NARRATIVE = re.compile(r"(?:(?:et al\.|and colleagues|studies|work|authors?)\s*\[[^\]]+\]|"
    r"\b[A-Z][\w-]+\s*\[[^\]]+\])\s*(?:,\s*(?:for instance|for example),)?\s*"
    r"(?:propos|introduc|develop|demonstrat|investigat|evaluat|observ|reveal|identif|suggest|argu|"
    r"build|employ|determin|advocat|provid|examin|show|refin|offer|extend|establish|address|test|highlight|analy[sz]|assess|found)\w*")
_EMPIRICAL = re.compile(r"\b(?:(?:prior |previous |recent |empirical )?(?:research|studies|experiments|results) "
    r"(?:have |has )?(?:expos|demonstrat|highlight|show|suggest|indicat|found|reveal)|"
    r"(?:reduc|increas|improv)\w* .{0,30}(?:accuracy|performance|error)|strong correlation)\b", re.I)
_TOPIC_CLAIM = re.compile(r"\b(?:tied|related|attribut|arise|contribut|facilitat|lead|result|effect|induc|"
    r"exhibit|compris|consist|enabl|specif|caus|detect|mitigat|approach|method|benchmark|amplif|risk)\w*", re.I)
_EXPLICIT_EXAMPLE = re.compile(
    r"^(?:(?:typical|representative|canonical) examples? (?:include|are)\b|"
    r".{1,100}\]\s+(?:is|are|serves? as) (?:an? )?(?:representative|typical|canonical) examples?\b|"
    r"(?:this|the) (?:task|method|objective|architecture) (?:was|is) (?:first )?(?:introduced|proposed) "
    r"(?:in|by)\b)", re.I)
_METHOD_ACTION = re.compile(r"\s*(?:method|approach|model|algorithm)\s+"
    r"(?:divides?|partitions?|encodes?|clusters?|learns?|predicts?|reconstructs?)\b", re.I)
_NAMED_ACTION = re.compile(
    r"^\s*(?:(?:,\s*(?:and\s+)?|\s+and\s+)[A-Z][\w -]{0,45}\s*\[[\d ,–-]+\])*\s*,?\s*"
    r"(?:also\s+)?(?:uses?|adopts?|leverages?|employs?|optimizes?|trains?|focus(?:es)?|extracts?|"
    r"incorporates?|alternates?|applies|apply|combines?|refines?|introduces?|reflects?|provides?|"
    r"utilizes?|integrates?|of{1,2}ers?|grounds?|illustrates?)\b")
_INTRODUCED_NAME = re.compile(r"\b(?:propos(?:e[ds]?|ing)|introduc(?:e[ds]?|ing)|present(?:s|ed|ing)?|develop(?:s|ed|ing)?)\s+"
                              r"([A-Z][\w’'-]*(?:\s+[\w’'-]+){0,9})$")
_INTRODUCED_BY = re.compile(r"^\s+(?:is|was|were|are)\s+(?:first\s+)?(?:proposed|introduced|presented|developed)\s+by\s+[A-Z]")


def _named_study_credit(clause, marker, ref):
    if _number_values(marker) != [printed_number(ref)]:
        return False
    prefix = clause[:marker.start()].rstrip()
    title = ref.get("title") or ""
    example = re.search(r"\b(?:agents?|approach(?:es)?|methods?|systems?|frameworks?) "
                        r"(?:such as|like) ([A-Z][\w-]{2,})$", prefix)
    action = clause[marker.end():]
    if example and _NAMED_ACTION.match(action):
        if _key(example[1]) in _key(title):
            return True
        # Some paper titles omit the system name. Require the survey's
        # description of what the system does to agree with that title.
        def content_terms(value):
            return {re.sub(r"(?<=\w{4})(?:ing|ed)$", "", w) for w in _terms(value) - WEAK_TERMS if len(w) >= 4}
        if len(content_terms(action) & content_terms(title)) >= 2:
            return True
    # A paragraph need not repeat the section name when it credits a named
    # study explicitly. Verify the expanded name against its printed title.
    expanded = re.sub(r"\s*\([\w-]{2,16}\)$", "", prefix)
    active = _INTRODUCED_NAME.search(expanded)
    if active and len(active[1]) >= 6 and _key(active[1]) in _key(title):
        return True
    if not _INTRODUCED_BY.match(clause[marker.end():]):
        return False
    name = re.search(r"([A-Z][\w-]{2,})$", prefix)
    if not name:
        return False
    if _key(name[1]) in _key(title):
        return True
    # Some titles spell out a mixed-case abbreviation, e.g. SimCLR for
    # Simple ... Contrastive Learning ... Representations. Require each
    # component to start a distinct title word in the original order.
    parts = re.findall(r"[A-Z][a-z]*", name[1])
    if len(parts) < 3 or "".join(parts) != name[1] or not any(len(p) > 1 for p in parts):
        return False
    words = iter(re.findall(r"[a-z]+", title.lower()))
    return all(any(word.startswith(part.lower()) for word in words) for part in parts)


def _attributes_study(corpus, ref, quote, topic, label, inline_subject):
    rid = ref["id"]
    for clause in _CITATION_CLAUSE.split(quote):
        if not corpus.has_marker(rid, clause):
            continue
        if corpus.numbers.get(rid) is None:
            calls = list(_author_calls(clause))
            author, year = corpus.author_year[rid]
            own = [m for _, _, m in calls if author_key(m["author"]) == author and year in YEAR_TOKEN.findall(m["years"])]
            # "Smith (2023) fine-tunes GPT-2 (Radford et al., 2019)" credits
            # Smith with the fine-tuning. The second marker identifies its backbone.
            if (any(m.re is NARRATIVE for _, _, m in calls) and not any(m.re is NARRATIVE for m in own)
                    or all(re.search(r"\((?:e\.g\.|such as)\s*,?\s*[^()]*\(\s*$", clause[:m.start()], re.I)
                           for m in own)
                    or re.match(r"\s*(?:in contrast to|compared (?:to|with)|unlike)\b", clause, re.I)):
                continue
        if inline_subject and _EXPLICIT_EXAMPLE.match(clause.strip()):
            return True
        for marker in NUMERIC.finditer(clause):
            if corpus.numbers.get(rid) in _number_values(marker):
                named = SYSTEM_NAME.search(clause[:marker.start()])
                if (named and named[1][0].isupper() and len(named[1]) >= 3
                        and _number_values(marker) == [printed_number(ref)]
                        and _key(named[1]) in _key(ref.get("title") or "")
                        and _NAMED_ACTION.match(clause[marker.end():])):
                    return True
                # "Retrieval-augmented generation (RAG) [..]" explicitly names its studies.
                prefix = re.sub(r"\s*\([A-Z][A-Z0-9-]+\)\s*$", "", clause[:marker.start()])
                if (_named_study_credit(clause, marker, ref) or _key(prefix).endswith(_key(label))
                        or _METHOD_ACTION.match(clause[marker.end():])
                        or (re.search(r"\b(?:avenue|line|strand) of (?:research|work)\s*$", prefix, re.I)
                        and STUDY_ROLE.search(clause[marker.end():]))):
                    return True
        if (topic & _terms(clause) and (STUDY_ROLE.search(clause) or _TOPIC_CLAIM.search(clause))
                or _NARRATIVE.search(clause) or _EMPIRICAL.search(clause)):
            return True
    return False


def _body_placements(corpus, nodes, references, section_scoped):
    """Require both a matching heading and a local citation describing the study."""
    labels = _heading_index(corpus, nodes)
    headings = ({sid:_section_label(corpus, sid) for sid in corpus.headings} if section_scoped else corpus.headings)
    counts = Counter(_key(heading) for heading in headings.values())
    repeated = {key for key, count in counts.items() if count > 1}
    run_in = defaultdict(list)
    parents = {n["id"]: n["parentId"] for n in nodes}
    def within(node, branch):
        nid = node["id"]
        while nid is not None:
            if nid == branch["id"]:
                return True
            nid = parents.get(nid)
        return False
    for node in nodes:
        for ev in node["evidence"]:
            if ev["kind"] == "text":
                run_in[ev["sectionId"], ev["blockIndex"]].append(node)
    for sid, sources in corpus.by_section.items():
        if sid not in headings:
            continue
        scope = sid if section_scoped else None
        section_node = _heading_node(headings[sid], labels, scope, repeated)
        parent = section_node
        numbered_sections = {}
        for src in sources:
            evidence = corpus.text[src]
            if evidence["kind"] != "text":
                continue
            text = evidence["text"]
            label, numbered = _inline_subject(text)
            heading_node = _heading_node(label, labels, scope, repeated) if label else None
            if not heading_node and not label:
                # MinerU can join a bold run-in heading and its paragraph without
                # punctuation. Use the exact label only within its own anchored block.
                local = {n["id"]:n for n in run_in[sid, evidence["blockIndex"]]
                         if re.match(re.escape(n["label"]) + r"(?=\s|[.:])", text.replace(r"\*", "*"), re.I)}
                if local:
                    heading_node = _distinct_heading(list(local.values()))
                if heading_node:
                    label = heading_node["label"]
            number = re.match(r"^(\d+(?:\.\d+)+)\s+", text)
            if number or numbered:
                # An omitted printed heading closes its previous sibling's scope.
                # Its own citations still belong to the closest retained ancestor.
                prefix = number[1].rpartition(".")[0] if number else ""
                parent = numbered_sections.get(prefix, section_node)
            if section_scoped and heading_node and parent and not within(heading_node, parent):
                heading_node = None
            if number or numbered:
                parent = heading_node or parent
                if number:
                    numbered_sections[number[1]] = parent
            node = heading_node or parent
            if not node:
                continue
            topic = (_terms(node["label"]) | _terms(label or "")) - WEAK_TERMS
            for rid, quotes in corpus.cites.get(src, {}).items():
                if rid not in references:
                    continue
                for quote in sorted(quotes, key=len):
                    if (len(quote) > 970 or not corpus.has_marker(rid, quote)
                            or not corpus.cited_excerpt(src, rid, quote) or BACKGROUND.search(quote)
                            or not _attributes_study(corpus, references[rid], quote, topic, node["label"], label)):
                        continue
                    bridge = dict(evidence, text=quote)
                    placement = (node, bridge, label if label and not numbered else None, None)
                    ref = references[rid]
                    if _supports_placement(placement, ref):
                        if label and _EXPLICIT_EXAMPLE.match(quote):
                            # Keep the named subject with "typical examples include ..." in the evidence card.
                            end = text.index(quote) + len(quote)
                            if end <= 970:
                                bridge["text"] = text[:end]
                        yield rid, placement
                        if not section_scoped:
                            break


def _citation_label(paper, ref):
    if paper["origin"] == "figure" and " · " in paper["evidence"]["text"]:
        text = paper["evidence"]["text"].split(" · ", 1)[1]
        end = 0
        for marker in NUMERIC.finditer(text):
            if paper["number"] in _number_values(marker):
                name = re.sub(r"^(?:e\.g\.?,?\s*)", "", text[end:marker.start()].lstrip(" ,;，"), flags=re.I).strip()
                if name:
                    return name
            end = marker.end()
    entry = ref.get("entry") or ""
    surname, _, _, _ = _author_info(entry)
    if surname:
        word = next((w for w in re.findall(r"[^\W\d_]+(?:[-’'][^\W\d_]+)*", entry) if author_key(w) == surname), "")
        if word:
            return word
    return ref.get("title") or ""


def _paper_row(paper, origin, ref):
    title = (ref.get("title") or ref.get("entry") or "").strip()
    # Some PDFs append venue metadata to the extracted title field.
    title = re.split(r"\.\s+In\s+(?:(?:Proceedings|Proc\.|Advances in Neural)\b|"
                     r"[A-Z][A-Za-z]{2,}\s+[’']\d\d\b)", title, maxsplit=1)[0]
    row = dict(paper, origin=origin, number=printed_number(ref), title=title, year=publication_year(ref))
    row["citationLabel"] = _citation_label(row, ref)
    return row


def _citation_key(rid, evidence):
    return (rid, evidence["sectionId"], evidence["page"], evidence["blockIndex"], evidence["kind"], evidence["text"])


def _citations_below(nodes, placements):
    parents = {n["id"]: n["parentId"] for n in nodes}
    below = defaultdict(set)

    def record(node, rid, evidence):
        key = _citation_key(rid, evidence)
        parent = parents[node["id"]]
        while parent in parents and key not in below[parent]:
            below[parent].add(key)
            parent = parents[parent]

    for node in nodes:
        for paper in node["papers"]:
            record(node, paper["referenceId"], paper["evidence"])
    for rid, (node, evidence, _, _) in placements:
        record(node, rid, evidence)
    return below


_TABLE_RANGE = re.compile(r"\b(?:tables?|tabs?\.)\s*(\d+)(?:\s*[-–—]\s*(\d+))?(?=\s*(?:[);:]|$))", re.I)
_TABLE_CAPTION = re.compile(r"^\s*(?:table|tab\.)\s*(\d+)\s*[:.\s]", re.I)
_STUDY_COLUMN = re.compile(r"(?:methods?|approach(?:es)?|models?|papers?|stud(?:y|ies)|works?)(?:\s+names?)?", re.I)
_DATA_COLUMN = re.compile(r"datasets?(?:\s*/\s*environments?)?|benchmarks?", re.I)
_CATEGORY_COLUMN = re.compile(r"(?:.+\s+)?(?:categor(?:y|ies)|strateg(?:y|ies)|domain|type)", re.I)


def _table_category(root, categories, children):
    """Follow only unambiguous row labels within the containing chapter."""
    node = root
    for name in categories:
        def words(value):
            return {re.sub(r"(?:ion|ive)$", "", w) for w in _terms(value)}
        target = words(name)
        matches = [child for child in children[node["id"]] if target and target <= words(child["label"])]
        if len(matches) != 1:
            break
        node = matches[0]
    return node


def _table_placements(folder, reader, nodes, corpus, references):
    # A numbered table named in a printed section title belongs to that section,
    # even when MinerU placed the actual appendix table after the bibliography.
    owners = defaultdict(dict)
    labels = defaultdict(list)
    children = defaultdict(list)
    local = defaultdict(list)
    locations = defaultdict(set)
    for section in reader.get("sections", []):
        for block in section.get("blocks", []):
            match = _TABLE_CAPTION.match(block.get("caption") or "")
            if block.get("kind") == "table" and match:
                locations[int(match[1])].add((section["id"], block.get("block_index")))
    for node in nodes:
        labels[_key(node["label"])].append(node)
        children[node["parentId"]].append(node)
        for sid in {e["sectionId"] for e in node["evidence"] if e["kind"] == "text"}:
            local[sid].append(node)
    for sid, section in corpus.sections.items():
        label = _section_label(corpus, sid)
        match = _TABLE_RANGE.search(label)
        if not match:
            continue
        start, end = int(match[1]), int(match[2] or match[1])
        for node in labels[_key(label)]:
            if not any(ev["sectionId"] == sid and ev["kind"] == "text" for ev in node["evidence"]):
                continue
            for number in locations:
                if start <= number <= end:
                    owners[number][node["id"]] = node
    markdown = folder / "cloud/full.md"
    if not locations or not markdown.is_file():
        return
    by_author = _author_index(references)
    by_number = unique_printed_numbers(references)
    for section, block, quote, table in table_passages(folder, reader, " ".join(markdown.read_text().split()),
                                                      include_columns=True):
        caption = table["caption"]
        match = _TABLE_CAPTION.match(caption)
        columns = table.get("columns", [])
        if not match or not columns:
            continue
        number = int(match[1])
        if len(locations[number]) != 1 or len(owners[number]) > 1:
            continue
        sid = section["id"]
        nodes_here = local[sid]
        heading = _key(_section_label(corpus, sid)) if sid in corpus.sections else ""
        physical = _distinct_heading([n for n in nodes_here if _key(n["label"]) == heading])
        named = [n for n in nodes_here if len(n["label"].split()) >= 2 and _key(n["label"]) in _key(caption)]
        node = next(iter(owners[number].values()), None)
        if node is None and named:
            longest = max(len(_key(n["label"])) for n in named)
            matches = [n for n in named if len(_key(n["label"])) == longest]
            node = _distinct_heading(matches)
        categories = []
        example = next((c for h,c in columns if re.fullmatch(r"(?:example|representative) (?:works|studies|papers)", h, re.I)), None)
        if example and physical:
            categories = list(dict.fromkeys(c for h,c in columns if _CATEGORY_COLUMN.fullmatch(h)))
            node = _table_category(physical, categories, children)
            if node is physical:
                continue
            cell = example
        else:
            if node is None:
                continue
            # Only a primary method column, or the dataset column of a dataset
            # comparison, identifies the study. Ignore citations in other cells.
            primary = [(h,c) for h,c in columns if not _CATEGORY_COLUMN.fullmatch(h)]
            if not primary:
                continue
            header, cell = primary[0]
            if not (_STUDY_COLUMN.fullmatch(header) or (_DATA_COLUMN.fullmatch(header)
                    and re.search(r"dataset|benchmark", caption, re.I))):
                continue
        marker = re.search(r"\([^()]*\b(?:18|19|20)\d{2}[a-z]?\)\s*$", cell)
        if marker:
            ids = [_printed_reference(marker[0], by_author, references)]
        else:
            ids = [by_number.get(str(n)) for m in NUMERIC.finditer(cell) for n in _number_values(m)]
        evidence = {"sectionId":section["id"], "page":block["page"], "blockIndex":block["block_index"],
                    "kind":"table", "text":" · ".join([caption, *categories, cell])}
        for rid in filter(None, ids):
            yield rid, (node, evidence, None, None)


def _references_by_topic(survey_map, corpus, references, tables=()):
    nodes = survey_map["nodes"]
    parents = {n["parentId"] for n in nodes}
    leaves = [node for node in nodes if node["id"] not in parents]
    synthesized = survey_map.get("structure") == "synthesized"
    # A section can introduce its own studies even when it has subtopics.
    # For the same cited sentence, keep a supplement at the most specific placements.
    placements = list(_body_placements(corpus, nodes if synthesized else leaves, references, synthesized))
    # A chapter table can summarize a study already placed in a finer category.
    # Show only additional studies at the broad section.
    ancestors = {node["id"]:node["parentId"] for node in nodes}
    covered = defaultdict(set)
    def record(nid, rid):
        while nid in ancestors and rid not in covered[nid]:
            covered[nid].add(rid)
            nid = ancestors[nid]
    for node in nodes:
        for paper in node["papers"]:
            record(node["id"], paper["referenceId"])
    for rid, (node, _, _, _) in placements:
        record(node["id"], rid)
    for rid, placement in tables:
        nid = placement[0]["id"]
        if rid not in covered[nid]:
            placements.append((rid, placement))
            record(nid, rid)
    below = _citations_below(nodes, placements) if synthesized else {}
    rows = {node["id"]:{} for node in nodes}
    choices = defaultdict(list)
    originals = set()
    for node in nodes:
        for paper in node["papers"]:
            rid = paper["referenceId"]
            if rid not in references or rid in rows[node["id"]]:
                continue
            origin = paper.get("origin") or ("figure" if paper["evidence"]["kind"] == "figure" else "survey")
            if origin == "supplement" and _citation_key(rid, paper["evidence"]) in below.get(node["id"], ()):
                continue
            row = _paper_row(paper, origin, references[rid])
            rows[node["id"]][rid] = row
            if origin != "supplement":
                originals.add(rid)
            if node["id"] not in parents:
                choices[rid].append((node, row["evidence"], None, None))
    for rid, placement in placements:
        node, evidence, _, _ = placement
        if _citation_key(rid, evidence) in below.get(node["id"], ()):
            continue
        by_paper = rows[node["id"]]
        if rid not in by_paper:
            by_paper[rid] = _paper_row({"referenceId":rid, "evidence":evidence}, "supplement", references[rid])
        if not any(option[0]["id"] == node["id"] and option[1] == evidence for option in choices[rid]):
            choices[rid].append(placement)
    # Keep one study in every category supported by the survey. Only the optional
    # close reading needs a preferred passage per category.
    for rid, options in choices.items():
        preferred = {}
        for option in sorted(options, key=lambda x: (x[1]["kind"] != "text", not x[2])):
            preferred.setdefault(option[0]["id"], option)
        choices[rid] = list(preferred.values())
    return rows, choices, originals


# In a paraphrase the direction of a comparison and any paper-specific name still need
# direct support. Local vocabulary overlap alone can accept a reversal or invented acronym.
COMPARISONS = [re.compile(pattern, re.I) for pattern in (
    r"\b(?:increas\w*|higher|more|greater|amplif\w*|grow\w*|rose|rise\w*)\b",
    r"\b(?:decreas\w*|lower|less|fewer|reduc\w*|cut|drops?|dropped|fell|half|halv\w*)\b",
    r"\b(?:never|cannot|unable|no|not|without|fails?|failed)\b",
    r"\b(?:best|highest|most|top)\b", r"\b(?:worst|lowest|least)\b",
)]


def _supported_label(label, quote, title):
    terms = _terms(label)
    numbers = r"\d+(?:[,.]\d+)*%?"
    names = re.findall(r"\b(?:[A-Z]{2,}(?:[-.][A-Za-z0-9]+)*|[A-Z][a-z]+[A-Z][A-Za-z]*)\b", label)
    return (len(quote) >= 20 and len(terms) >= 2 and len(terms & _terms(quote)) / len(terms) >= .7
            and not re.search(r"\b(?:the same|this|these|it|them|the latter|the former)\s*$", label, re.I)
            and not terms <= _terms(title)
            and set(re.findall(numbers, label)) <= set(re.findall(numbers, quote))
            and all(name.casefold() in quote.casefold() for name in names)
            and all(not pattern.search(label) or pattern.search(quote) for pattern in COMPARISONS))


SECONDARY_ROLE = re.compile(
    r"\b(?:baselines? (?:such as|include|using)|compared (?:with|against|to)|"
    r"(?:draw(?:s|ing)? inspiration|borrow(?:s|ing)?|derived) from|inspired by|built (?:upon|on) (?:the )?(?:code|implementation)|"
    r"(?:challenges?|tasks?|applications?) (?:like|such as)|generated (?:.{0,80}?)?(?:by|using|with)|(?:data|content|outputs?) (?:.{0,70}?)?originates? from|"
    r"(?:initialized|initialised|fine-tuned) (?:from|on top of)|using .{0,25} as (?:the |a )?baseline)\b", re.I)
AFTER_CITATION_ROLE = re.compile(
    r"^(?:\s*(?:and|,)\s*[\w-]+\s*\[[^\]]+\])?\s*(?:as (?:a |the )?(?:baseline|backbone|generator)|"
    r"(?:is|was|were|are) (?:only )?used (?:as (?:a |the )?(?:baseline|backbone)|to generate))\b", re.I)
SYSTEM_NAME = re.compile(r"(?<![\w-])([A-Za-z][\w-]{2,})\s*$")


def _supports_placement(placement, ref, source=None):
    node, bridge, subject, _ = placement
    text = bridge["text"]
    identity = _key(source["title"] + " " + source["text"] if source else ref.get("title") or "")
    for marker in NUMERIC.finditer(text):
        if str(ref.get("number")) not in {str(n) for n in _number_values(marker)}:
            continue
        # A survey can print a valid bibliography number next to a different
        # explicitly named system. Never derive a second attribution from that mismatch.
        named = re.match(r"\s+(?:introduce[sd]?|propose[sd]?|present(?:s|ed)?) (?:the |a |an )?"
                         r"([A-Z][\w-]*(?: [A-Z][\w-]*){1,7}) \(([A-Z][A-Z0-9-]{1,12})\)",
                         text[marker.end():])
        if named and not any(_key(term) in identity for term in named.groups()):
            return False
        before = text[:marker.start()]
        if (re.search(r"^(?:However,\s*)?(?:as|given that|although|when confronted with)\b", text, re.I)
                and re.match(r"\s*,", text[marker.end():])):
            return False
        if re.search(r"\b(?:they|we|authors) [^;.]{0,70}\b(?:using|via|with the help of)\s+[^;.\[]+$", before, re.I):
            return False
        clause = re.split(r"[.;。；]", before)[-1][-200:]
        match = SYSTEM_NAME.search(clause)
        name = match[1] if match else ""
        # Compound system/dataset names and acronyms directly attached to this paper's marker.
        # Ordinary title-cased surnames and generic task abbreviations cannot establish identity.
        distinctive = (name and (re.search(r"[a-z][A-Z]|[A-Z][0-9]|-[A-Za-z]", name)
                       or name.isupper() and len(name) >= 4)
                       and name.upper() not in {"RLHF","LLMS","BLEU","ROUGE","BERTSCORE"})
        if distinctive:
            aliases = [_key(name)]
            if len(name) > 3 and re.search(r"[A-Z0-9]s$", name):
                aliases.append(_key(name[:-1]))
            if "-" in name and re.search(r"[a-z][A-Z]", name.split("-")[0]):
                aliases.append(_key(name.split("-")[0]))
            # A descriptive bibliography title often omits the system acronym.
            # The survey itself can explicitly credit "as demonstrated by X [n]".
            # Primary-paper findings still need the identity check against that paper.
            direct_credit = not source and (_named_study_credit(text, marker, ref)
                    or re.search(r"\b(?:as (?:demonstrated|shown) by|"
                        r"(?:this|the) (?:task|method|objective|architecture) (?:was|is) (?:first )?"
                        r"(?:introduced|proposed) (?:in|by))\s+$", clause[:match.start()], re.I))
            if not direct_credit and not any(alias in identity for alias in aliases):
                return False
        # In "A [i] proposed ... using the formulation of B [j]", the second
        # reference establishes the component, not the method credited to A.
        if _NARRATIVE.search(before) and re.search(
                r"\b(?:in (?:an?|the) .{0,32}formulation|using|based on|building on|borrowed from|"
                r"as implemented in|inspired by)\b[^;.!?]{0,85}$", before, re.I):
            return False
        if name and _key(name) in {_key(node["label"]), _key(subject or "")}:
            continue
        if SECONDARY_ROLE.search(clause) or AFTER_CITATION_ROLE.search(text[marker.end():]):
            return False
    return True


def _sentence_sources(rid, source):
    locations = [{"section": source["kind"], "url": source["url"], "text": source["text"][:7000]}]
    for paragraph in source.get("passages", [])[:8]:
        if (paragraph.get("kind") == "fulltext" and paragraph.get("url") and paragraph.get("text")
                and type(paragraph.get("page")) is int and paragraph["page"] > 0):
            locations.append({"section":"fulltext", "page":paragraph["page"], "url":paragraph["url"],
                              "text":paragraph["text"][:2400]})
    blocks = [(rid, "", loc["text"], {}) for loc in locations]
    evidence = {}
    for loc, (_, _, quotes, _) in zip(locations, _indexed_passages(blocks)):
        for key, quote in quotes.items():
            evidence[key] = dict(loc, text=quote)
    return evidence


def _fingerprint(data):
    text = json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return sha256(text.encode()).hexdigest()


def _saved_rows(path, evidence, placements):
    try:
        rows = json.loads(path.read_text())["concepts"]
        if not isinstance(rows, list) or any(not isinstance(r, dict) or type(r.get("bridge")) is not int
                or not 0 <= r["bridge"] < len(placements) or not _valid_label(r.get("label"))
                or r.get("relation") not in RELATIONS for r in rows):
            return None
        return [r for r in rows if r["evidence"] in evidence.values()]
    except (OSError, ValueError, KeyError, TypeError):
        return None


def _prepare_paper(folder, rid, placements, source, model):
    evidence = _sentence_sources(rid, source)
    scope = [[node["id"], node["label"], bridge, subject, heading] for node,bridge,subject,heading in placements]
    cache = folder / "survey-paper-notes" / _fingerprint([READING_VERSION, aliyun.chat_endpoint(), model, rid, source["title"], scope])
    path = cache / (_fingerprint(evidence) + ".json")
    saved = _saved_rows(path, evidence, placements)
    hit = saved is not None
    previous = saved or []
    if not hit and cache.exists():
        for older in sorted(cache.glob("*.json"), key=lambda item: item.stat().st_mtime, reverse=True):
            previous = _saved_rows(older, evidence, placements) or []
            if previous:
                break
    contexts = [{"id": i, "parent": node["label"], "subtopic": subject, "surveyQuote": bridge["text"]}
                for i,(node,bridge,subject,_) in enumerate(placements)]
    record = {"paper":rid, "title":source["title"], "placements":contexts,
              "sentences":{key:ev["text"] for key,ev in evidence.items()}}
    if previous:
        # A newly recovered full text can extend the same verified placement without moving its claims.
        record["existingConcepts"] = [r["label"] for r in previous]
        record["placements"] = [contexts[previous[0]["bridge"]]]
    return {"record":record, "evidence":evidence, "path":path, "previous":previous, "hit":hit}


def _ask_for_papers(model, ask, records, feedback=None):
    payload = {"papers": records}
    if feedback:
        payload["review"] = feedback
    for attempt in range(3):
        try:
            result = ask(model, READ_PAPERS, payload, tokens=2300)
            break
        except (HTTPError, URLError, TimeoutError) as error:
            code = getattr(error, "code", None)
            if attempt == 2 or code is not None and code not in {408,429,500,502,503,504}:
                raise
            retry_after = error.headers.get("Retry-After") if isinstance(error, HTTPError) and error.headers else None
            delay = min(20, int(retry_after)) if retry_after and retry_after.isdecimal() else 2 ** (attempt + 1)
            sleep(delay)
    concepts = result.get("concepts")
    if not isinstance(concepts, list):
        raise ValueError("Missing primary-paper concepts")
    skipped = result.get("skipped")
    return concepts, {rid for rid in skipped if isinstance(rid, str)} if isinstance(skipped, list) else set()


def _checked_claims(ids, choices, prepared, concepts):
    sentences = {r:prepared[r]["evidence"] for r in ids}
    accepted, assigned = defaultdict(list), {}
    for row in concepts[:len(ids) * 4]:
        if not isinstance(row, dict):
            continue
        rid, index, span = row.get("paper"), row.get("bridge"), row.get("sentence")
        label, rel = row.get("label"), row.get("relation")
        if (not isinstance(rid,str) or rid not in sentences or type(index) is not int
                or not 0 <= index < len(choices[rid]) or not isinstance(span,str) or span not in sentences[rid]
                or not _valid_label(label) or not isinstance(rel,str) or rel not in RELATIONS):
            continue
        previous = prepared[rid]["previous"]
        prev_index, prior = assigned.get(rid, (previous[0]["bridge"] if previous else index, set()))
        if prev_index != index or span in prior or len(prior) >= 2:
            continue
        node, bridge, subject, heading = choices[rid][index]
        label = label.strip()
        evidence = sentences[rid][span]
        quote = evidence["text"]
        title = prepared[rid]["record"]["title"]
        if not _supported_label(label, quote, title):
            # A misindexed verbatim label can only be relocated to a unique source sentence of this paper.
            matches = [(key, ev) for key, ev in sentences[rid].items() if label.casefold() in ev["text"].casefold()]
            if len(matches) == 1:
                span, evidence = matches[0]
                quote = evidence["text"]
        if span in prior:
            continue
        if (_key(label) in {_key(node["label"]), _key(subject or "")}
                or not _supported_label(label, quote, title)):
            continue
        accepted[rid].append({"bridge":index, "label":label, "relation":rel, "evidence":evidence})
        prior.add(span)
        assigned[rid] = (index, prior)
    return accepted


def _read_batch(ids, choices, prepared, model, ask):
    concepts, skipped = _ask_for_papers(model, ask, [prepared[r]["record"] for r in ids])
    accepted = _checked_claims(ids, choices, prepared, concepts)
    missing = [rid for rid in ids if rid not in accepted and rid not in skipped]
    if missing:
        feedback = {"instruction":"The previous cards for these papers were missing or could not be "
                    "anchored to ONE selected source sentence. Pick a relevant sentence, copy its "
                    "most informative 3-9 consecutive words, and keep the matching bridge and sentence IDs. "
                    "Do not combine conclusions or introduce synonyms. Explicitly skip if unsupported.",
                    "unverified":[c for c in concepts if isinstance(c, dict) and c.get("paper") in missing]}
        retry, _ = _ask_for_papers(model, ask, [prepared[r]["record"] for r in missing], feedback)
        accepted.update(_checked_claims(missing, choices, prepared, retry))
    return accepted


def expand_survey_map(folder, survey_map, model=None, *, ask=None, read_sources=None):
    """Recover grounded studies before choosing the branches of a synthesized map."""
    reader = json.loads((folder / "reader.json").read_text())
    references = {rid:ref for rid, ref in resolved_reference_catalogue(reader).items() if ref.get("link_kind") != "resource"}
    corpus = Sources(folder, reader)
    tables = (_table_placements(folder, reader, survey_map["nodes"], corpus, references)
              if survey_map.get("structure") == "synthesized" else ())
    rows, choices, originals = _references_by_topic(survey_map, corpus, references, tables)
    eligible = [rid for rid in choices if rid in references and paper_link_signature(references[rid])]
    sources = (read_sources or read_paper_sources)(folder, [references[r] for r in eligible]) if model and eligible else {}
    ids = [rid for rid in eligible if rid in sources and sources[rid].get("text")]
    placements = {rid:[option for option in choices[rid] if _supports_placement(option, references[rid], sources[rid])]
                  for rid in ids}
    prepared = {rid:_prepare_paper(folder, rid, placements[rid], sources[rid], model) for rid in ids if placements[rid]}
    pending = [rid for rid, item in prepared.items() if not item["hit"]]
    batches = [pending[i:i+BATCH_SIZE] for i in range(0, len(pending), BATCH_SIZE)]
    failed = False
    with ThreadPoolExecutor(max_workers=3, thread_name_prefix="read-cited-paper") as pool:
        tasks = [(batch, pool.submit(copy_context().run, _read_batch, batch, placements, prepared, model, ask or _ask)) for batch in batches]
        for batch, task in tasks:
            try:
                accepted = task.result()
            except Exception as error:
                logging.getLogger(__name__).warning("Cited paper reading failed (%s, HTTP %s)",
                                                    type(error).__name__, getattr(error, "code", None))
                failed = True
                continue
            for rid in batch:
                item = prepared[rid]
                known = {_key(row["label"]) for row in item["previous"]}
                quotes = [row["evidence"] for row in item["previous"]]
                for row in accepted[rid]:
                    key = _key(row["label"])
                    if key not in known and row["evidence"] not in quotes:
                        item["previous"].append(row)
                        known.add(key)
                        quotes.append(row["evidence"])
                path = item["path"]
                path.parent.mkdir(parents=True, exist_ok=True)
                _write_json(path, {"concepts":item["previous"]})
    used = set()
    for rid in ids:
        for node, _, _, _ in choices[rid]:
            rows[node["id"]][rid]["title"] = sources[rid]["title"]
    for rid, item in prepared.items():
        for claim in item["previous"]:
            node = placements[rid][claim["bridge"]][0]
            paper = rows[node["id"]][rid]
            finding = {"title":sources[rid]["title"], "label":claim["label"], "relation":claim["relation"], **claim["evidence"]}
            if finding not in paper.get("findings", []):
                paper["findings"] = [*paper.get("findings", []), finding]
            used.add(rid)
    nodes = [dict(node, papers=list(rows[node["id"]].values())) for node in survey_map["nodes"]]
    if survey_map.get("structure") == "synthesized":
        nodes = literature_branches(nodes)
        used.intersection_update(p["referenceId"] for node in nodes for p in node["papers"] if p.get("findings"))
    added = [p["referenceId"] for node in nodes for p in node["papers"] if p["origin"] == "supplement"]
    partial = model is not None and (failed or len(ids) < len(eligible))
    status = "empty" if not eligible else "unavailable" if partial and not ids else "partial" if partial else "ready"
    return {**survey_map, "nodes":nodes, "expansion":{"status":status, "attemptedPapers":len(eligible) if model else 0,
            "readPapers":len(ids), "usedPapers":len(used), "addedPapers":len(set(added) - originals),
            "addedAssignments":len(added), "retryable":partial, "reviewFailed":failed}}
