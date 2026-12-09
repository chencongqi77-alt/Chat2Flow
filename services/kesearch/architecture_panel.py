"""Build a scoped reading panel from the same PDF edition, map and selected source."""
from functools import lru_cache
import json
import re
from architecture_figures import catalog, clean, label, terms

_NUM = re.compile(r"^(\d+(?:\.\d+)*)[.\s]+\s*(?=\S)")
_REF = re.compile(r"\b(fig(?:ure)?s?|tab(?:le)?s?)\.?\s*([0-9]+|[IVX]+)\b",re.I)


@lru_cache(maxsize=4)
def _reader(path, signature):
    return json.loads(path.read_text())


def _sentence(t):
    t=clean(t)
    lines=re.split(r"(?<=[.!?。！？])\s+(?=[A-Z\u4e00-\u9fff])",t)
    first=next((s for s in lines if len(s)>=24),t)
    return first if len(first)<=420 else first[:417].rsplit(" ",1)[0]+"…"


def _citations(value):
    return {(("table" if m[1].lower().startswith("tab") else "figure"),m[2].upper()) for m in _REF.finditer(value)}


def _focus_quote(text):
    """Prefer a complete statement about structure over an introductory filler sentence."""
    text=clean(text)
    sentences=re.split(r"(?<=[.!?。！？])\s+(?=[A-Z\u4e00-\u9fff])",text)
    choices=[s for s in sentences[:8] if 35<=len(s)<=660 and
             not re.match(r"^(?:Fig(?:ure)?\.?\s*\d|Tab(?:le)?\.?\s*\d)",s,re.I)]
    if not choices: return _sentence(text)
    signal=re.compile(r"\b(?:consists? of|three (?:critical )?(?:layers|aspects)|divid(?:es?|ed) into|categor(?:iz|is)(?:e|ed)|grouped (?:by|into)|at the core|involves?|is defined|refers? to|pipeline is|relationships? between|we distinguish|framework consists|classified into)\b|分为|由.{1,20}组成",re.I)
    return max(enumerate(choices),key=lambda item: (4*bool(signal.search(item[1]))-
               3*bool(re.search(r"^In this section|^In recent years|^These approaches will",item[1],re.I))-
               .18*item[0]))[1]


def _section_name(s):
    return label(re.sub(r"^\s*(?:\d+(?:\.\d+)*|[IVXLCDM]+|[A-Z])(?:[.)]\s*|\s+)", "", s or "", flags=re.I)).casefold()


_LOCATOR = re.compile(r"[\s(（\[]*(?:§\s*|(?:section|sec\.?|chapter|chap\.?)\s+)(\d+(?:\.\d+)*|[ivxlcdm]+)[\s)）\]]*$",re.I)
_ZH_LOCATOR = re.compile(r"[\s(（\[]*第\s*([一二三四五六七八九十百\d.]+)\s*[章节][\s)）\]]*$")
_PREFIX = re.compile(r"^\s*(?:第\s*([一二三四五六七八九十百\d.]+)\s*[章节]\s*|(?:§\s*|(?:chapter|section)\s+)?(\d+(?:\.\d+)*|[ivxlcdm]+|[a-z])(?:[.)、：:]\s*|\s+))",re.I)


def node_section(sections,node):
    """Resolve a printed chapter independently of the section containing a taxonomy figure."""
    text=clean(node.get("label",""))
    marker=_LOCATOR.search(text) or _ZH_LOCATOR.search(text)
    if marker:text=text[:marker.start()].strip()
    prefix=_PREFIX.match(text)
    number=(marker[1] if marker else (prefix[1] or prefix[2]) if prefix else "").casefold()
    normalize=lambda t:label(t).casefold().strip(" :：–—-")
    name=normalize(text[prefix.end():] if prefix else text)
    records=[]
    for s in sections:
        title=clean(s.get("title",""));head=_PREFIX.match(title)
        records.append((s,(head[1] or head[2]).casefold() if head else "",normalize(title[head.end():] if head else title)))
    candidates=[s for s,n,t in records if t==name and (not number or n==number)]
    if not candidates and marker and not any(t==name for _,__,t in records):
        candidates=[s for s,n,_ in records if n==number]
    if len(candidates)==1:return candidates[0]
    text_ids={e.get("sectionId") for e in node.get("evidence",[]) if e.get("kind")=="text"}
    confirmed=[s for s in candidates if s.get("id") in text_ids]
    return confirmed[0] if len(confirmed)==1 else None


def _choose(items, focus, paper, heading, parent, raw, scope_pages):
    ranked=[]
    goal=label((paper or {}).get("methodLabel") or (paper or {}).get("title") or (focus or {}).get("label",""))
    q=terms(goal)
    cited=_citations(raw)
    for f in items:
        text=f["caption"]
        words=terms(text)
        number=(f["kind"],f["number"])
        spots={s["id"] for s in f["spots"]}
        near=min([abs(f["page"]-p) for p in scope_pages] or [40])
        if not focus:
            overview=bool(re.search(r"overview|taxonomy|organization|organisation|框架|总览|分类",text,re.I))
            if not overview: continue
            score=8+min(4,len(spots))*.2-min(12,f["page"])*.65
            reason="全篇总览"
        else:
            shared=len(q&words)
            # A generic keyword ("graph", "safety") alone cannot attach an unrelated figure.
            topical=bool(q) and (goal.casefold() in text.casefold() or shared>=2 and shared/len(q)>=.5)
            quote_ref=number in cited
            printed=not paper and focus["id"] in spots
            ancestor=not paper and parent and (parent["id"] in spots or
                       label(parent["label"]).casefold() in text.casefold())
            if paper:
                # The source paper, not merely its survey branch, must be named or cite this figure.
                if not (topical or quote_ref and near<=1): continue
            elif not (quote_ref or printed or topical or ancestor and near<=5): continue
            score=(13 if quote_ref else 0)+(8 if printed else 0)+(8 if topical else 0)+(3 if ancestor else 0)
            score+=max(0,3-near)*.8
            if focus and re.search(r"overview|taxonomy",text,re.I) and len(spots)>3: score-=1
            reason="正文引用" if quote_ref else "图中同名节点" if printed else "图注对应" if topical else "上级主题参考图"
        ranked.append((score,f["page"],f,reason))
    ranked.sort(key=lambda x:(-x[0],x[1]))
    return [{**f,"match":reason} for _,__,f,reason in ranked[:3]]


def present(folder,survey,concept,paper_id,note):
    path=folder/"reader.json"
    if survey.get("status")!="ready" or not path.is_file() or note.get("reason")=="invalid-scope":
        return note
    stat=path.stat()
    reader=_reader(path,(stat.st_size,stat.st_mtime_ns))
    nodes=survey["nodes"]
    by_id={n["id"]:n for n in nodes}
    focus=by_id.get(concept)
    if concept and not focus: return note
    paper=next((p for p in (focus or {}).get("papers",[]) if p["referenceId"]==paper_id),None) if paper_id else None
    if paper_id and not paper: return note

    sections=reader.get("sections",[])
    by_section={s["id"]:s for s in sections}
    direct=([paper["evidence"]] if paper else (focus or {}).get("evidence",[]))
    ids={e.get("sectionId") for e in direct}
    scope=[s for s in sections if s["id"] in ids]
    primary=None
    if focus and not paper:
        primary=node_section(sections,focus)
        if primary:
            scope=[primary]
            direct=[e for e in direct if e.get("sectionId")==primary["id"]]
        elif any(n.get("parentId")==focus["id"] for n in nodes):
            # A figure's hosting chapter is not evidence about the branch it depicts.
            text_ids={e.get("sectionId") for e in direct if e.get("kind")=="text"}
            scope=[s for s in scope if s["id"] in text_ids]
    if not focus:
        scope=[s for s in sections if re.search(r"abstract|摘要",s.get("title",""),re.I)][:1] or sections[1:2]
    heading=next(iter(scope),{})
    parent=by_id.get((focus or {}).get("parentId"))
    enclosing=None
    # Lightweight PDF outlines can mistake a numbered paragraph for a top-level section.
    # Use the preceding printed sectional heading only as contextual evidence.
    if heading and not _NUM.match(heading["title"]):
        for s in reversed(sections[:sections.index(heading)]):
            if _NUM.match(s["title"]):
                enclosing=next((n for n in nodes if label(n["label"]).casefold() in s["title"].casefold() and
                                any(e["sectionId"]==s["id"] for e in n["evidence"])),None)
                break
    passages=[]
    verified=note.get("sources",[])
    def read_source(e):
        s=by_section.get(e.get("sectionId"),{})
        return next((b.get("text") for b in s.get("blocks",[]) if b.get("block_index")==e.get("blockIndex")
                     and b.get("page")==e.get("page") and b.get("type")=="text"),None)
    def add(e,t):
        if not e.get("page") or not t: return
        txt=_focus_quote(t)
        if len(txt)>=14 and not any(txt==x["text"] for x in passages):
            passages.append({**e,"text":txt})
    for e in direct:
        if e.get("kind")=="text" and (paper or not scope):
            # For a selected reference keep its citation-local quote, not an adjacent full paragraph.
            add(e,e["text"] if paper else read_source(e) or e["text"])
    raw=" ".join(clean(e.get("text","")) for e in direct)
    if not paper:
        for s in scope:
            first=True
            for b in s.get("blocks",[]):
                if b.get("type")!="text": continue
                t=b.get("text","")
                if len(t)<30: continue
                raw+=" "+clean(t)
                if re.search(r"(?m)^\s*(?:Fig(?:ure)?|Tab(?:le)?)\.?\s*(?:\d+|[IVX]+)\s*[:.]",t):
                    # Text extraction of a diagram interleaves labels, caption and body.
                    # Only use narrative before a caption when the first lines read as prose.
                    t=re.split(r"(?m)^\s*(?:Fig(?:ure)?|Tab(?:le)?)\.?\s*(?:\d+|[IVX]+)\s*[:.]",t,maxsplit=1)[0]
                    if not t or len(t.splitlines()[0])<30: continue
                if first and re.search(r"\.\s+(?:Since|Because|The|In)\b",s.get("title","")):
                    # Rejoin split heading/paragraph at a PDF line break.
                    t=s["title"].split(". ",1)[1]+"\n"+t
                    if passages and passages[0].get("blockIndex")==b.get("block_index"): passages.pop(0)
                first=False
                add({"sectionId":s["id"],"blockIndex":b.get("block_index"),"page":b.get("page"),"kind":"text"},t)
    for e in verified:
        if not focus or paper or not scope or e.get("sectionId") in {s["id"] for s in scope}:
            add(e,e.get("text"))
    pages={p.get("page") for p in direct if p.get("page")}
    figures=_choose(catalog(folder,reader,nodes),focus,paper,heading,parent or enclosing,raw,pages)
    kids=[n for n in nodes if n.get("parentId")==concept]
    if not focus:
        # A paragraph accidentally promoted to a root by the map is not an author-defined division.
        chapter_keys={_section_name(s.get("title")) for s in sections if
                      re.match(r"^\s*(?:\d+|[IVXLCDM]+)\.?\s+(?!\d)",s.get("title",""),re.I)}
        top=[n for n in kids if label(n["label"]).casefold() in chapter_keys]
        if len(top)>=2: kids=top
    matches=[]
    subsections=[]
    def rel(n,kind,ref=None):
        if not n or len(matches)>=6: return
        item=ref or n
        refs=[item["evidence"]] if ref else item.get("evidence",[])
        ev=next((e for e in refs if e.get("kind")=="text"),next(iter(refs),{}))
        matches.append({"id":n["id"],"paper":ref["referenceId"] if ref else None,
                        "label":label((ref.get("methodLabel") or ref.get("title") or ref["referenceId"]) if ref else n["label"]),
                        "kind":kind,"text":_sentence(ev.get("text","")),"page":ev.get("page")})
    if paper:
        rel(focus,"所属主题")
    else:
        for n in kids[:4]: rel(n,"下级主题" if focus else "全篇分支")
        prefix=_NUM.match(heading.get("title","")) if focus else None
        if prefix:
            # Some original subsections have no map node. They can still be read at their PDF location.
            number=prefix[1]+"."
            for sec in sections:
                sub=_NUM.match(sec.get("title",""))
                if not sub or not sub[1].startswith(number) or "." in sub[1][len(number):]: continue
                subsections.append(sec)
                if any(_section_name(sec["title"])==label(n["label"]).casefold() for n in nodes): continue
                block=next((b for b in sec.get("blocks",[]) if b.get("type")=="text" and b.get("page") and b.get("text")),None)
                if block and len(matches)<5:
                    matches.append({"id":sec["id"],"sectionId":sec["id"],"blockIndex":block.get("block_index"),
                                    "label":sec["title"],"kind":"原文小节","page":block["page"],"text":_focus_quote(block["text"])})
            order={_section_name(s["title"]):i for i,s in enumerate(subsections)}
            matches.sort(key=lambda r:order.get(_section_name(r["label"]) if r.get("sectionId") else label(r["label"]).casefold(),len(order)))
            if len(passages)==1 and subsections:
                for sec in subsections:
                    block=next((b for b in sec.get("blocks",[]) if b.get("type")=="text" and b.get("text")),None)
                    if block:
                        add({"sectionId":sec["id"],"blockIndex":block.get("block_index"),"page":block.get("page"),"kind":"text"},block["text"])
                        break
        if focus:
            existing={x["id"] for x in matches}|{concept,(parent or {}).get("id")}
            for n in nodes:
                term=label(n["label"])
                if n["id"] in existing or len(term)<5: continue
                mention=next((p for p in passages if re.search(r"(?<!\w)"+re.escape(term)+r"(?!\w)",p["text"],re.I)),None)
                if mention and len(matches)<4:
                    matches.append({"id":n["id"],"label":term,"kind":"原文提及","text":mention["text"],"page":mention["page"]})
        for p in (focus or {}).get("papers",[])[:2]: rel(focus,"关联文献",p)
        if parent or enclosing: rel(parent or enclosing,"上级主题" if parent else "所在章节")
        if focus and parent:
            for n in nodes:
                if n.get("parentId")==parent["id"] and n["id"]!=concept: rel(n,"同级方向")
    layer="代表论文" if paper else "细分方法" if parent or enclosing else "研究方向" if focus else "全篇总览"
    topic=label((paper or {}).get("title") or (focus or {}).get("label") or survey["title"])
    child_names="、".join(label(n["label"]) for n in kids[:3])
    if paper: summary=f"综述在「{label(focus['label'])}」主题下关联了这篇工作。"
    elif len(subsections)>=2:
        names="、".join(_NUM.sub("",s["title"],count=1) for s in subsections[:4])
        summary=f"作者在「{topic}」下依次讨论 {names}"+(" 等主题。" if len(subsections)>4 else "。")
    elif focus and child_names: summary=f"「{topic}」在导图中进一步分为 {child_names}"+(" 等方向。" if len(kids)>3 else "。")
    elif (parent or enclosing): summary=f"这一方法出现在「{label((parent or enclosing)['label'])}」的讨论中。"
    elif child_names: summary=f"这篇综述的导图从 {child_names}"+(" 等方向展开。" if len(kids)>3 else " 三个方向展开。" if len(kids)==3 else " 展开。")
    else: summary=f"当前选区聚焦「{topic}」。"
    if not (figures or passages or matches): return note
    panel={"scope":layer,"title":topic,"sourceMode":"excerpts" if note.get("status")!="ready" else "verified",
           "summary":summary,"figures":figures,"passages":passages[:3],"related":matches,
           "parent":label((parent or enclosing)["label"]) if parent or enclosing else None}
    if primary:panel["chapterId"]=primary["id"]
    return {**note,"panel":panel}
