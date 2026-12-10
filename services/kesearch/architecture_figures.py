"""Locate actual captioned graphics and printed node labels. Coordinates are local to the PDF."""
from functools import lru_cache
from contextlib import closing
from hashlib import sha256
import logging
import os
import re
import struct
import tempfile
from threading import RLock
import zlib

import pypdfium2 as pdf

pdfium_lock = RLock()  # PDFium must not be used concurrently, even on distinct documents.
CAP = re.compile(r"^(Fig(?:ure)?\.?|Tab(?:le)?\.?|图|表)\s*([0-9]+[a-z]?|[IVX]+)\s*[:.：．]?\s+", re.I)
_PRINTED = re.compile(r"^(?:Fig(?:ure)?\.?|Tab(?:le)?\.?|图|表)\s*(?:[0-9]+[a-z]?|[IVX]+)(?:\s*[:.：．]|\s*$)", re.I)
ASSET = re.compile(r"[a-f0-9]{64}\.(?:png|jpe?g|webp|gif)$")


def clean(s):
    return re.sub(r"\s+", " ", re.sub(r"(?<=[a-z])-\s*\n\s*(?=[a-z])", "", str(s or ""))
                  .replace("\x02", "").replace("\ufffe", "")).strip()


def label(s):
    return re.split(r"(?<=\w)\.\s+(?=[A-Z][a-z]+\s)", clean(s), maxsplit=1)[0].rstrip(" .")


def terms(s):
    return set(re.findall(r"[a-z0-9]{3,}|[\u4e00-\u9fff]{2,}", clean(s).lower())) - {
        "the", "for", "with", "and", "from", "figure", "table", "overview", "methods", "method", "based", "using"}


def caption_id(s):
    m = CAP.match(clean(s) + " ")
    if m:
        kind = "table" if m[1].lower().startswith("tab") or m[1] == "表" else "figure"
        return kind, m[2].upper()


def unite(items):
    return (min(b[0] for b in items), min(b[1] for b in items),
            max(b[2] for b in items), max(b[3] for b in items))


def find_boxes(text, word, limit=36):
    finder = text.search(word, match_whole_word=True)
    try:
        for _ in range(limit):
            pos = finder.get_next()
            if not pos:
                break
            i, n = pos
            if 0 < n < 256:
                yield unite([text.get_charbox(j) for j in range(i, i+n)])
    finally:
        finder.close()


def region(page, cap, kind):
    """Prefer an embedded image/form. Group vector paths near the caption for vector diagrams and tables."""
    w, h = page.get_size()
    x, y, _, top = cap
    objects = [(o.type, o.get_bounds()) for o in page.get_objects(max_depth=1) if o.type in (2, 3, 5)]
    def near_x(b):
        return b[0]-18 <= x <= b[2]+18
    candidates = []
    for typ, b in objects:
        if typ not in (3, 5) or not near_x(b) or b[2]-b[0] < 55 or b[3]-b[1] < 25:
            continue
        if -10 <= b[1]-top < 45:
            candidates.append((abs(b[1]-top), (b[0], max(b[1], top+2), b[2], b[3])))
        if kind == "table" and 0 < y-b[3] < 95:
            candidates.append((y-b[3], b))
    if candidates:
        box = min(candidates, key=lambda x:x[0])[1]
    else:
        # Join vertically neighbouring drawing primitives on the same side of the caption.
        below = kind == "table"
        paths = [b for typ,b in objects if typ==2 and b[2]-b[0]>=2 and
                 (b[3]<y+1 if below else b[1]>=top-1) and
                 not (x>w*.53 and b[2]<w*.50)]
        paths.sort(key=lambda b:-b[3] if below else b[1])
        group = []
        frontier = y if below else top
        for b in paths:
            distance = frontier-b[3] if below else b[1]-frontier
            if distance > ((100 if below else 42) if not group else 33):
                break
            group.append(b)
            frontier = min(frontier,b[1]) if below else max(frontier,b[3])
        if len(group)<3:
            return None
        box = unite(group)
        if not near_x(box):
            return None
    l,b,r,t = box
    if r-l<50 or t-b<23 or (r-l)*(t-b)>w*h*.86:
        return None
    return max(0,l-2), max(0,b-2), min(w,r+2), min(h,t+2)


def hotspots(text, box, names, outlines=()):
    l,b,r,t = box
    found = []
    for key, name in names:
        # Short aliases are accepted only when an exact printed phrase lies inside the figure.
        variants = [name, re.sub(r"^LLM\s+", "", name, flags=re.I), name.replace(" and ", "/")]
        if len(name.split())>1 and name.split()[0].lower() in ("evaluation", "safety"):
            variants.append(name.split(" ",1)[1])
        for word in dict.fromkeys(variants):
            if len(word)<3:
                continue
            matches = [a for a in find_boxes(text, word) if a[0]>=l-1 and a[1]>=b-1 and a[2]<=r+1 and a[3]<=t+1]
            if len(matches)!=1:
                continue
            x,y,X,Y=matches[0]
            if X<=x or Y<=y:
                continue
            # Expand to a single enclosing vector shape when the page supplies one.
            containers=[s for s in outlines if l<=s[0]<=x+.5 and b<=s[1]<=y+.5 and
                        X-.5<=s[2]<=r and Y-.5<=s[3]<=t and 6<s[3]-s[1]<(t-b)*.48 and
                        X-x<=s[2]-s[0]<(r-l)*.65 and (s[3]-s[1])*(s[2]-s[0])<(t-b)*(r-l)*.21]
            if containers:
                x,y,X,Y=min(containers,key=lambda s:(s[2]-s[0])*(s[3]-s[1]))
            found.append({"id":key,"label":name,"box":[round(max(0,(x-l-2)/(r-l)),4),round(max(0,(t-Y-2)/(t-b)),4),
                                                      round(min(1,(X-l+2)/(r-l)),4),round(min(1,(t-y+2)/(t-b)),4)]})
            break
    return found


def store_png(folder, page, box):
    w,h=page.get_size()
    l,b,r,t=box
    scale=min(3.0,1250/max(r-l,t-b))
    bmp=page.render(scale=scale,crop=(l,b,w-r,h-t),rev_byteorder=True,force_bitmap_format=pdf.raw.FPDFBitmap_BGR)
    try:
        pixels=bytes(bmp.buffer)
        rows=b"".join(b"\0"+pixels[y*bmp.stride:y*bmp.stride+bmp.width*3] for y in range(bmp.height))
        def chunk(tag, data):
            return struct.pack(">I",len(data))+tag+data+struct.pack(">I",zlib.crc32(tag+data))
        png=b"\x89PNG\r\n\x1a\n"+chunk(b"IHDR",struct.pack(">2I5B",bmp.width,bmp.height,8,2,0,0,0))+chunk(b"IDAT",zlib.compress(rows,5))+chunk(b"IEND",b"")
    finally:
        bmp.close()
    asset=sha256(png).hexdigest()+".png"
    directory=folder/"assets"
    directory.mkdir(exist_ok=True)
    if not (directory/asset).exists():
        with tempfile.NamedTemporaryFile(dir=directory,delete=False) as f:
            f.write(png)
        os.replace(f.name,directory/asset)
    return asset


@lru_cache(maxsize=8)
def _catalog(folder, identity, names, pages, cloud):
    # Only pages containing a parser figure or a caption in the text layer are opened.
    items={}
    for pg,kind,num,caption,asset,sid,block in cloud:
        items[(pg,kind,num)]={"page":pg,"kind":kind,"number":num,"caption":caption,"asset":asset,"sectionId":sid,
                              "blockIndex":block,"spots":[]}
    with pdf.PdfDocument(str(folder/"source.pdf")) as doc:
        for pg in pages:
            if not 1<=pg<=len(doc):
                continue
            with closing(doc[pg-1]) as page:
                if page.get_rotation():
                    continue
                w,h=page.get_size()
                if min(w,h)<=0 or max(w,h)>5000:
                    continue
                with closing(page.get_textpage()) as text:
                    lines=text.get_text_bounded().splitlines()
                    for i,line in enumerate(lines):
                        m=_PRINTED.match(line.strip())
                        if not m:
                            continue
                        info=caption_id(line.strip())
                        if not info:
                            continue
                        kind,num=info
                        cap=next(find_boxes(text,m[0].strip()),None)
                        box=region(page,cap,kind) if cap else None
                        if not box:
                            continue
                        key=(pg,kind,num)
                        item=items.get(key, {})
                        # A cloud extraction and a native crop can have different margins.
                        # Render the calibrated PDF crop for interactive labels.
                        outlines=[o.get_bounds() for o in page.get_objects(max_depth=1) if o.type==2]
                        spots=hotspots(text,box,names,outlines)
                        asset=store_png(folder,page,box) if spots or not item else item["asset"]
                        tail=clean(" ".join([line.strip()[m.end():],*lines[i+1:i+3]])).split(". ")[0].strip()
                        caption=item.get("caption") or (m[0].strip()+" "+tail).strip()[:330]
                        items[key]={**item,"kind":kind,"number":num,"page":pg,"caption":caption,"asset":asset,
                                    "spots":spots,"box":[round(1000*box[0]/w),round(1000*(h-box[3])/h),
                                                       round(1000*box[2]/w),round(1000*(h-box[1])/h)]}
    return list(items.values())


def catalog(folder, reader, nodes):
    cloud, pages=[],set()
    for section in reader.get("sections",[]):
        for block in section.get("blocks",[]):
            pg=block.get("page")
            if type(pg)!=int: continue
            caption=clean(block.get("caption") or block.get("text"))
            info=caption_id(caption)
            if block.get("type")=="figure" and info:
                asset=(block.get("src") or "").rsplit("/",1)[-1]
                if ASSET.fullmatch(asset) and (folder/"assets"/asset).is_file():
                    cloud.append((pg,*info,caption[:420],asset,section["id"],block.get("block_index")))
                pages.add(pg)
            elif re.search(r"(?:^|\n)\s*(?:Fig(?:ure)?\.?|Tab(?:le)?\.?|图|表)\s*(?:\d+|[IVX]+)\s*[:.：．]",block.get("text",""),re.I):
                pages.add(pg)
    source=folder/"source.pdf"
    if not source.is_file(): return []
    stat=source.stat()
    names=tuple((n["id"], label(n["label"])[:140]) for n in nodes[:200])
    try:
        with pdfium_lock:
            return _catalog(folder,(stat.st_size,stat.st_mtime_ns),names,tuple(sorted(pages)),tuple(cloud))
    except (OSError,ValueError,RuntimeError,pdf.PdfiumError) as exc:
        logging.getLogger(__name__).warning("PDF figure lookup unavailable (%s)",type(exc).__name__)
        return [{"page":pg,"kind":k,"number":n,"caption":c,"asset":a,"sectionId":s,"blockIndex":i,"spots":[]}
                for pg,k,n,c,a,s,i in cloud]
