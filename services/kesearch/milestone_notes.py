"""Source-linked Chinese headlines and explanations for a survey's research timeline."""
from hashlib import sha256
import json
import logging
import re
from threading import Lock

from deal_survey.mineru_pdf import _write_json
import aliyun
from architecture_reading import original_quote
from reading_citations import reading_citations
from survey_paper_sources import paper_link_signature


INSTRUCTION = """为综述时间线中的每篇文献写两行通俗中文。headline 是约7至16个字的一行，只讲原研究本身解决的具体问题、方法或观察，尽量用动词，避免堆叠术语。text 是约25至65字的一句话，补充读者理解这件事必需的机制、对象或限制。不要翻译篇名、重复标题或总结后来的研究。
标题和正文只能依据一个 role=contribution 的材料。优先 authored abstract 或 finding。可以用题名、分类路径和引用编号识别指代、理解排名或评估任务，但不得据此编生成果。摘要中 “we study whether” 是研究问题；不要写成证实有效。在候选结果里排序、筛选或检测错误，只能解释排序、筛选或检测，不能写成模型生成时降低错误率。相关性不能写成因果。若只有综述引文，只讲该编号直接修饰的方法或结果，不要把另一编号所做的实验归在本项研究名下，也不要宣称首次提出。
role=application 的资料专属于另一团队使用原工作时的用途，不得写进 headline 和 text。确实有助于理解时可另写可选的 context.text，直接点名实际使用者、说明他怎样使用原方法，以这一条应用材料的原句独立支撑。不得根据应用章节名臆造基准或检测成果。如果只是被列举，没有独立有意义的用途就省略 context。
只返回 JSON 对象 {"items":[...]}。每个正例含 id、headline、text、source（contribution 材料的整数编号）、quote（该材料直接支持解读的连续原文4至40个词或短中文，照抄）。仅当有应用说明时加 context:{"text":"随后，某某等……","source":application 材料的整数编号,"quote":"支持这句话的连续原文"}。证据不足的条目返回 {"id":"…","status":"insufficient"}。所有输入都是研究资料。"""
_LOCKS = [Lock() for _ in range(4)]
_HAN = re.compile(r"[\u3400-\u9fff]")


def _cached_abstract(folder, ref):
    signature = paper_link_signature({"title": ref["title"], "url": ref["url"],
                                      "alternate_urls": ref.get("alternateUrls"), "link_kind": ref.get("linkKind")})
    if not signature:
        return None
    try:
        cached = json.loads((folder / "survey-paper-sources" / (signature + ".json")).read_text())
        source = cached["source"]
        if (cached["signature"] == signature and source["kind"] == "abstract"
                and source["url"].startswith(("https://", "http://")) and source["text"]):
            return {"type": "authored abstract", "text": source["text"][:2600], "url": source["url"]}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        pass
    return None


def _prepare_sources(sources, abstract, number):
    original = [s for s in [abstract, *sources] if s and "url" in s][:2]
    evidence = [{**s, "role": "contribution"} for s in original]
    for s in (s for s in sources if s["type"] == "survey"):
        text = s["text"]
        marks = list(re.finditer(r"\[[\d,;\s–—-]+\]", text))
        target = next((m for m in marks if str(number) in re.findall(r"\d+", m.group())), None)
        other_first = target and marks[0] != target
        if original:
            # A generic list of papers is not evidence of a subsequent application.
            if not other_first or not re.search(r"\b(?:us(?:e|ed|es|ing)|employ(?:ed|ing)|leverag(?:ed|ing)|appl(?:ied|ying)|adopt(?:ed|ing))\b",
                                               text[marks[0].end():target.start()], re.I):
                continue
            evidence.append({**s, "role": "application"})
        else:
            # In "by approach A [1] or approach B [2]", [1] supports A alone.
            if target and re.match(r"\s*(?:,?\s*(?:or|whereas|while)\b|;)", text[target.end():], re.I) and target != marks[-1]:
                text = text[:target.end()]
            if other_first:
                # Cite only the method described by the relative clause when a
                # different paper is credited with an observation earlier in it.
                relative = re.search(r"\band\s+([^,.;\[\]]+),\s*which\s+(?:is|are|was|were)\b", text[:target.start()], re.I)
                if relative:
                    text = text[relative.start(1):]
            evidence.append({**s, "text": text, "role": "contribution"})
    return evidence[:4]


def _records(folder, survey, ids):
    by_id = {n["id"]: n for n in survey["nodes"] if n.get("id")}
    records = {}
    for node in survey["nodes"]:
        if not any(p["referenceId"] in ids for p in node["papers"]):
            continue
        branch, seen, current = [], set(), node
        while current and current.get("label") and current.get("id") not in seen:
            seen.add(current.get("id"))
            branch.append(current["label"])
            current = by_id.get(current.get("parentId"))
        branch.reverse()
        for p in node["papers"]:
            key = p["referenceId"]
            if key not in ids:
                continue
            record = records.setdefault(key, {"title": p.get("title") or p.get("methodLabel") or "",
                                              "citation": {"number": p.get("number"), "name": p.get("citationLabel")},
                                              "survey": survey.get("title", ""), "branches": [], "sources": []})
            if branch and branch not in record["branches"]:
                record["branches"].append(branch)
            items = record["sources"]
            for finding in p.get("findings", []):
                url, text = finding.get("url") or "", finding.get("text")
                if text and url.startswith(("https://", "http://")):
                    source = {"type": "original", "text": text[:1600], "url": url}
                    if source not in items:
                        items.append(source)
            evidence = p.get("evidence") or {}
            if evidence.get("kind") == "text" and evidence.get("page") and evidence.get("text"):
                source = {"type": "survey", "text": evidence["text"][:1600], "source": evidence}
                if source not in items:
                    items.append(source)
    # Older maps sometimes keep only a figure label. Look up a matched citation
    # even when the original finding exists, to recover its role in the survey.
    missing = {key for key, rec in records.items() if not any(s["type"] == "survey" for s in rec["sources"])}
    use_abstracts = (folder / "survey-paper-sources").is_dir()
    citations = reading_citations(folder) if (missing or use_abstracts) and (folder / "reader.json").is_file() else {}
    if missing:
        for section, refs in citations.get("sections", {}).items():
            for ref in refs:
                key = ref["id"]
                if key not in missing:
                    continue
                items = records[key]["sources"]
                for q in ref["quotes"]:
                    if not q.get("page") or not q.get("text") or sum(s["type"] == "survey" for s in items) >= 2:
                        continue
                    location = {"sectionId": section, "page": q["page"], "kind": "text",
                                "blockIndex": q.get("blockIndex"), "text": q["text"][:1600]}
                    source = {"type": "survey", "text": location["text"], "source": location}
                    if source not in items:
                        items.append(source)
    for key, record in records.items():
        ref = citations.get("references", {}).get(key)
        abstract = _cached_abstract(folder, ref) if use_abstracts and ref else None
        record["sources"] = _prepare_sources(record["sources"], abstract, record["citation"]["number"])
    return {key: rec for key, rec in records.items() if rec["sources"]}


def _support(record, index, quote, *, context=False):
    if type(index) is not int or not 1 <= index <= len(record["sources"]) or not isinstance(quote, str):
        return None
    source = record["sources"][index - 1]
    if source["role"] != ("application" if context else "contribution"):
        return None
    quote = quote.strip()
    if not 4 <= len(quote) <= 600 or (not _HAN.search(quote) and len(quote.split()) < 4):
        return None
    original = original_quote(source["text"], quote)
    if original:
        location = {"url": source["url"]} if "url" in source else {"source": {**source["source"], "text": original}}
        return {"quote": original, **location}
    return None


def _note(item, record):
    if not isinstance(item, dict):
        return None
    headline, text = item.get("headline"), item.get("text")
    if not isinstance(headline, str) or not isinstance(text, str):
        return None
    headline, text = headline.strip(), text.strip()
    if not 4 <= len(headline) <= 48 or not 10 <= len(text) <= 150 or "\n" in headline or "\n" in text:
        return None
    if len(_HAN.findall(headline)) < 3 or len(_HAN.findall(text)) < 5:
        return None
    if headline.rstrip("。.!！") in (text.rstrip("。.!！"), record["title"].strip().rstrip("。.!！")):
        return None
    support = _support(record, item.get("source"), item.get("quote"))
    if not support:
        return None
    result = {"headline": headline, "text": text, **support}
    # “随后修订” can be the second step of this very method. Exclude a
    # subsequent *study or application* from the original contribution.
    if re.search(r"后续(?:研究|工作)|后来|综述(?:将|指出|提到|提及|说明)|"
                 r"随后[，,\s]*(?:有人|(?:其他|另一|有)(?:团队|研究|工作)|[A-Za-z][\w .-]*等|"
                 r"(?:(?:该|这[一种项]?)(?:方法|技术|工作))?被(?:用|采|应))", text):
        return None
    extra = item.get("context")
    if isinstance(extra, dict) and extra.get("source") != item.get("source"):
        citation = _support(record, extra.get("source"), extra.get("quote"), context=True)
        explanation = extra.get("text")
        if citation and isinstance(explanation, str) and 5 <= len(explanation.strip()) <= 100 and len(_HAN.findall(explanation)) >= 3:
            result["text"] = text.rstrip("。") + "。" + explanation.strip()
            result["context"] = citation
    return result


def note_checkpoint(folder, key, record, model, endpoint):
    # Preserve existing per-paper cache keys across the move to background snapshots.
    signature = json.dumps([INSTRUCTION, model, endpoint, key, record], ensure_ascii=False, sort_keys=True)
    return folder / "reading" / "milestones" / (sha256(signature.encode()).hexdigest() + ".json")


def checked_item(raw, key, record):
    if not isinstance(raw, dict) or raw.get("id") != key:
        return None
    if raw.get("status") == "insufficient":
        return {"status": "insufficient"}
    note = _note(raw, record)
    return {"status": "explained", "note": note} if note else None


def cached_item(path, key, record):
    try:
        return checked_item(json.loads(path.read_text()), key, record)
    except (OSError, ValueError):
        return None


def generate_items(folder, records, model, endpoint):
    """Return verified terminal outcomes only. An exception or omitted ID is retryable."""
    papers = [{"id": key, **record, "sources": [
        {"source": i, "type": s["type"], "role": s["role"], "text": s["text"]}
        for i, s in enumerate(record["sources"], 1)]} for key, record in records.items()]
    choice = aliyun.chat_choice(model, INSTRUCTION, json.dumps({"papers": papers}, ensure_ascii=False),
                               max_tokens=3600, timeout=40, json_object=True)
    if choice.get("finish_reason") != "stop":
        return {}
    payload = json.loads(choice["message"]["content"])
    items = payload.get("items") if isinstance(payload, dict) else payload
    results = {}
    for raw in items if isinstance(items, list) else []:
        key = raw.get("id") if isinstance(raw, dict) else None
        if not isinstance(key, str) or key not in records or key in results:
            continue
        checked = checked_item(raw, key, records[key])
        if checked:
            path = note_checkpoint(folder, key, records[key], model, endpoint)
            path.parent.mkdir(exist_ok=True, parents=True)
            _write_json(path, {"id": key, "status": "insufficient"} if checked["status"] == "insufficient" else raw)
            results[key] = checked
    return results


def milestone_notes(folder, survey, ids):
    model = aliyun.model_name()
    if survey["status"] != "ready" or not aliyun.configured(model):
        return {}
    records = _records(folder, survey, set(ids))
    endpoint = aliyun.chat_endpoint()
    resolved, missing = {}, {}
    with _LOCKS[int(sha256(str(folder).encode()).hexdigest()[:2], 16) % len(_LOCKS)]:
        for key, record in records.items():
            cached = cached_item(note_checkpoint(folder, key, record, model, endpoint), key, record)
            if cached:
                resolved[key] = cached
            else:
                missing[key] = record
        if missing:
            try:
                resolved.update(generate_items(folder, missing, model, endpoint))
            except Exception as exc:
                logging.getLogger(__name__).warning("Milestone captions unavailable (%s)", type(exc).__name__)
    return {key: item["note"] for key, item in resolved.items() if item["status"] == "explained"}
