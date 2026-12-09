"""Apply an optional human-edited reading guide to its exact PDF and resolvable scopes."""
import json
import re
from functools import lru_cache
from pathlib import Path

from architecture_figures import catalog, label
from architecture_panel import _reader, _section_name

GUIDES=Path(__file__).with_name("reading-guides")
SECTION="ar-section:"

@lru_cache(maxsize=16)
def _guide(pdf,size,mtime):
    if not GUIDES.is_dir(): return None
    with pdf.open("rb") as f:
        from hashlib import file_digest
        digest=file_digest(f,"sha256").hexdigest()
    path=GUIDES/(digest+".json")
    if path.is_file():
        g=json.loads(path.read_text(encoding="utf-8"))
        if g.get("source")==digest: return g
    return None

def section_survey(folder,survey,concept):
    if not concept or not concept.startswith(SECTION) or survey.get("status")!="ready":return survey
    path=folder/"reader.json"
    if not path.is_file():return survey
    st=path.stat()
    sections=_reader(path,(st.st_size,st.st_mtime_ns)).get("sections",[])
    sec=next((s for s in sections if s["id"]==concept[len(SECTION):]),None)
    if not sec:return survey
    m=re.match(r"^(\d+(?:\.\d+)*)[.)]?\s+(.+)",sec["title"])
    if not m:return survey
    blocks=[{"sectionId":sec["id"],"blockIndex":b.get("block_index"),"page":b["page"],"text":b["text"][:350],"kind":"text"}
            for b in sec.get("blocks",[]) if b.get("type")=="text" and b.get("text") and b.get("page")]
    if not blocks:return survey
    higher=m[1].rsplit(".",1)[0]
    prev=next((s for s in sections if s["title"].startswith(higher+" ")),{})
    parent=next((n for n in survey["nodes"] if any(e.get("sectionId")==prev.get("id") for e in n["evidence"])),{})
    node={"id":concept,"label":m[2],"parentId":parent.get("id"),"relation":"原文小节","origin":"author","papers":[],"evidence":blocks[:2]}
    return {**survey,"nodes":[*survey["nodes"],node]}

def reviewed(folder,survey,concept,paper_id,response):
    panel=response.get("panel")
    path=folder/"source.pdf"
    if not panel or not path.is_file():return response
    st=path.stat();g=_guide(path,st.st_size,st.st_mtime_ns)
    if not g:return response
    rp=folder/"reader.json";st=rp.stat();reader=_reader(rp,(st.st_size,st.st_mtime_ns))
    entries=g["nodes"];sections=reader["sections"];nodes=survey["nodes"]
    nmap={label(n["label"]).casefold():n for n in nodes}
    smap={_section_name(s.get("title")):s for s in sections}
    def address(k):
        a=entries[k];en=a["en"].casefold()
        if k=="root":return {"id":"","label":a["zh"]}
        if a["section"]=="论文":
            for n in nodes:
                for p in n["papers"]:
                    t=" ".join(str(p.get(v) or "") for v in ("title","methodLabel","citationLabel")).casefold()
                    if a["zh"].casefold() in t and a["en"].split(" ")[0].casefold() in t and str(p.get("year")) in a["en"]:
                        return {"id":n["id"],"paper":p["referenceId"],"label":a["zh"]}
            return None
        if en in nmap:return {"id":nmap[en]["id"],"label":a["zh"]}
        if en in smap:
            s=smap[en];b=next((b for b in s["blocks"] if b.get("type")=="text" and b.get("page")),None)
            if b:return {"id":SECTION+s["id"],"label":a["zh"],"page":b["page"],"sectionId":s["id"],"blockIndex":b.get("block_index")}
        return None
    dest={k:address(k) for k in entries}
    scope=next((k for k,d in dest.items() if d and d["id"]==(concept or "") and d.get("paper")==paper_id),None)
    if not scope:return response
    a=entries[scope];style=g["figures"][a["figure"]]
    figures=catalog(folder,reader,nodes)
    fig=next((f for f in figures if f["kind"]==style["kind"] and f["number"]==style["number"] and f["page"]==style["page"]),None)
    if not fig:return response
    # Calibrated regions belong to this exact original crop. Different crop coordinates invalidate them.
    calibrated=fig and fig.get("box") and max(abs(b-c) for b,c in zip(style["box"],fig["box"]))<=2
    fig_list=panel["figures"]
    if fig:
        spots=[]
        anchor=scope
        while anchor and (anchor not in style["zones"] or not dest.get(anchor)):
            anchor=entries[anchor]["parent"]
        if calibrated:
            for k,rects in style["zones"].items():
                d=dest.get(k)
                if not d or (scope=="root" and entries[k]["parent"]!="root"):continue
                for rect in rects:spots.append({"id":d["id"],"label":d["label"],"box":rect})
        fig_list=[{**fig,"shortCaption":style["caption"],"spots":spots if calibrated else fig["spots"],
                   "crop":style["crop"] if calibrated else None,
                   "anchor":dest[anchor]["id"] if calibrated and anchor and anchor!="root" else None,"match":"论文原图"}]
    crumbs=[];par=a["parent"]
    while par:
        if dest.get(par):crumbs.insert(0,dest[par])
        par=entries[par]["parent"]
    rows=[]
    for k,zh,explain in a["related"]:
        d=dest.get(k)
        if d:
            rows.append({**d,"label":zh,"kind":"关联方向","text":explain,
                         "tone":next((i for i,k0 in enumerate(entries["root"]["related"]) if k0[0]==(k if entries[k]["parent"]=="root" else entries[k]["parent"])),1)})
    # Unrecognised works in this edition still link through their own actual evidence.
    if not rows:rows=panel["related"]
    guide={"title":a["zh"],"original":a["en"],"lead":a["lead"],"why":a["why"],"deep":a["deep"],
           "names":{("concept:"+d["id"] if d["id"] else "root"):d["label"] for d in dest.values() if d and not d.get("paper")},
           "section":a["section"],"crumbs":crumbs,"page":a["page"],"relationFirst":scope in ("root","defend"),
           "relationHeading":"三个方向如何关联" if scope=="root" else "由内到外看三层防御" if scope=="defend" else "同类方法与代表论文" if scope=="expression" else "关联节点",
           "whyHeading":"怎样读这张表" if style["kind"]=="table" else "为什么归入这里" if paper_id else "如何理解这一分支"}
    sources=panel["passages"][:2]
    if not sources and fig:sources=[{"page":fig["page"],"sectionId":fig.get("sectionId",""),"blockIndex":fig.get("blockIndex"),"kind":fig["kind"],"text":fig["caption"]}]
    if not sources:return response
    return {"status":"ready","text":a["lead"].replace("**",""),"sources":sources,
            "panel":{**panel,"sourceMode":"reviewed","guide":guide,"figures":fig_list,"related":rows}}
