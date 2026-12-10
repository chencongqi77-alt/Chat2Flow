import {useEffect,useRef,useState,type CSSProperties,type PointerEvent as ReactPointer} from 'react'
import {createPortal} from 'react-dom'
import {Check,Copy,Highlighter,MessageSquareText,NotebookPen,Plus,Sparkles,X} from 'lucide-react'
import type {PdfSelection} from '../../chat/readingPrompts'
import {newRequestId} from '../../api'
import {colors,type Color,type Clip,type Part,type Rect,type PdfHost} from './notebook'

export function Palette({value,onChoose,label}:{value:Color;onChoose:(color:Color)=>void;label:string}){
  return <div className="note-palette" role="group" aria-label={label}>{(Object.keys(colors) as Color[]).map(c=>
    <button key={c} type="button" title={colors[c][0]} aria-label={colors[c][0]} aria-pressed={value===c}
      style={{'--swatch':colors[c][3]} as CSSProperties} onClick={()=>onChoose(c)}>{c===value&&<Check size={13}/>}</button>)}</div>
}

type Draft={parts:Part[];text:string;area:boolean}
type Props={host:PdfHost;active:boolean;clips:Clip[];visible:boolean;crop:boolean;stopCrop:()=>void;
  onAsk:(quote:PdfSelection)=>void;
  highlights:Clip[];highlight:(clip:Clip)=>void;manage:(clip:Clip,anchor:DOMRect)=>void;
  insert:(clip:Clip,comment:boolean)=>void;reveal:(id:string)=>void;flash?:string;error:(s:string)=>void}
function viewport(host:PdfHost){
  const {width,height}=host.viewer.forDocument(host.id).get('stage').getViewportSize()
  const parent=host.surface.getBoundingClientRect()
  // A hidden mobile reading pane has no layout, even if the PDF stage retains its last size.
  if(!parent.width||!parent.height||!width||!height)return null
  // Locate the visible lens, including when EmbedPDF opens its thumbnail sidebar.
  const root=host.surface.querySelector('embedpdf-viewer')?.shadowRoot
  const canvas=root?.querySelector('canvas')
  for(let el=canvas?.parentElement;el;el=el.parentElement){
    const r=el.getBoundingClientRect()
    if(Math.abs(r.width-width)<2&&Math.abs(r.height-height)<2)
      return {top:r.top-parent.top,left:r.left-parent.left,width,height}
  }
  return {top:parent.height-height,left:parent.width-width,width,height}
}
const size=(r:Rect)=>({top:r.y,left:r.x,width:r.width,height:r.height})
export default function PdfMarks({host,active,clips,highlights,highlight,manage,visible,crop,stopCrop,insert,reveal,flash,error,onAsk}:Props){
  const {viewer,id,surface}=host
  const scope=viewer.forDocument(id)
  const stage=scope.get('stage')
  const [frame,setFrame]=useState(()=>viewport(host))
  const [draft,setDraft]=useState<Draft>()
  const [color,setColor]=useState<Color>('yellow')
  const [rubber,setRubber]=useState<Rect>()
  const start=useRef<{page:number;x:number;y:number}|undefined>(undefined)
  const menu=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    if(!active||!draft?.text)return
    function copy(event:ClipboardEvent){
      if(!event.clipboardData||window.getSelection()?.toString()||document.activeElement?.matches('input,textarea,[contenteditable=true]'))return
      event.clipboardData.setData('text/plain',draft!.text)
      event.preventDefault()
    }
    document.addEventListener('copy',copy)
    return ()=>document.removeEventListener('copy',copy)
  },[draft,active])
  useEffect(()=>{
    if(!active){setDraft(undefined);return}
    let raf=0,seq=0,alive=true
    const sel=viewer.forDocument(id).get('selection')
    const refresh=()=>{cancelAnimationFrame(raf);raf=requestAnimationFrame(()=>{if(alive)setFrame(viewport(host))})}
    const off1=stage.onCameraChanged(refresh),off2=stage.onViewportChanged(refresh)
    const off3=sel.onCommitted(async()=>{
      const ticket=++seq
      if(!sel.canCopy())return
      const snapshot=sel.getSnapshot()
      const parts:Part[]=[]
      for(const entry of snapshot.pages){
        const p=viewer.documents.getPage(entry.page,id)
        if(p&&entry.segments.length)parts.push({page:p.index+1,boxes:entry.segments.map(s=>s.rect)})
      }
      try{
        const text=(await sel.readText()).replace(/-\s*\n\s*/g,'-').replace(/\s+/g,' ').trim()
        if(!alive||ticket!==seq||!text||!parts.length)return
        sel.clear()
        setDraft({parts,area:false,text})
      }catch{if(alive)error('无法摘录这段文字，请使用区域摘录')}
    })
    function outside(e:PointerEvent){if(!menu.current?.contains(e.target as Node)){seq++;setDraft(undefined)}}
    function key(e:KeyboardEvent){if(e.key==='Escape'){setDraft(undefined);setRubber(undefined);start.current=undefined;stopCrop()}}
    const observer=new ResizeObserver(refresh);observer.observe(surface)
    document.addEventListener('pointerdown',outside,true);document.addEventListener('keydown',key)
    refresh()
    return ()=>{alive=false;off1();off2();off3();observer.disconnect();cancelAnimationFrame(raf);document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',key)}
  },[active,host,viewer,id,stage,surface,stopCrop,error])
  if(!active||!frame)return null
  const project=(part:Part)=>part.boxes.map(b=>stage.pageRectToViewport(part.page-1,b)).filter((v):v is NonNullable<typeof v>=>!!v)
  const clamp=(n:number,max:number)=>Math.max(0,Math.min(max,n))
  function point(e:ReactPointer){
    const r=e.currentTarget.getBoundingClientRect()
    return {x:e.clientX-r.left,y:e.clientY-r.top}
  }
  function begin(e:ReactPointer){
    if(!crop||!e.isPrimary||e.button!==0)return
    const hit=stage.getPageAt(point(e))
    const page=hit&&viewer.documents.getPage(hit.ref,id)
    if(!hit||!page)return
    e.currentTarget.setPointerCapture(e.pointerId)
    start.current={page:page.index,...hit.point}
    e.preventDefault()
  }
  function area(e:ReactPointer){
    const s=start.current
    if(!s)return
    const p=stage.viewportToPage(s.page,point(e)),page=viewer.documents.getPage(s.page,id)
    if(!page||!p)return
    const x=clamp(p.x,page.size.width),y=clamp(p.y,page.size.height)
    return {page:s.page+1,boxes:[{x:Math.min(x,s.x),y:Math.min(y,s.y),width:Math.abs(x-s.x),height:Math.abs(y-s.y)}]}
  }
  function finish(e:ReactPointer){
    const part=area(e)
    setRubber(undefined);start.current=undefined
    if(!part||part.boxes[0].width<4||part.boxes[0].height<4)return
    stopCrop();setDraft({parts:[part],area:true,text:''})
  }
  function collect(c:Color,comment=false,inkOnly=false){
    if(!draft)return
    if(!draft.area)setColor(c)
    const clip={...draft,color:c,id:'ext-'+newRequestId().slice(0,12)}
    if(inkOnly)highlight(clip)
    else insert(clip,comment)
    setDraft(undefined)
  }
  const anchor=draft?.parts.flatMap(project).find(b=>b.y+b.height>=0&&b.y<=frame.height)
  const chosen=draft?.area?'yellow':color
  const mobile=frame.width<520
  const menuWidth=Math.min(frame.width-8,mobile?292:512)
  const offset=mobile?90:48
  const pins:number[]=[]
  return createPortal(<div className="note-lens" style={frame}>
    {visible&&[...clips,...highlights].map((a,index)=>a.parts.map(part=>{
      const inkOnly=index>=clips.length
      const boxes=project(part),first=boxes[0]
      if(!first||first.y>frame.height||boxes.at(-1)!.y+boxes.at(-1)!.height<0)return null
      let y=first.y
      while(pins.some(p=>Math.abs(p-y)<22))y+=22
      pins.push(y)
      const edge=stage.getPageBox(part.page-1)
      const tone=colors[a.color]??colors.yellow
      return <div key={a.id+part.page} data-color={a.color} data-clip={a.id} className={'note-mark'+(a.id===flash?' flash':'')+(a.area?' area':'')}
        style={{'--ink':tone[1],'--wash':tone[3]} as CSSProperties}>
        {boxes.map((b,i)=><span key={i} style={size(b)}/>)}
        {edge&&<button type="button" title={inkOnly?'管理高亮':a.text||'查看区域摘录'} aria-label={inkOnly?'管理原文高亮':'查看第 '+part.page+' 页的'+tone[0]+'摘录'}
          style={{top:y,right:6}} onClick={e=>inkOnly?manage(a,e.currentTarget.getBoundingClientRect()):reveal(a.id)}>
          {inkOnly?<Highlighter size={14}/>:<NotebookPen size={14}/>}</button>}
      </div>
    }))}
    {draft?.parts.flatMap(project).map((r,i)=><span key={i} className="note-draft" style={size(r)}/>)}
    {crop&&<div className="note-crop" onPointerDown={begin} onPointerMove={e=>{const p=area(e);if(p)setRubber(project(p)[0])}}
      onPointerCancel={()=>{start.current=undefined;setRubber(undefined)}} onPointerUp={finish}>
      {rubber&&<span style={size(rubber)}/>}</div>}
    {draft&&anchor&&<div className={'note-float'+(mobile?' is-compact':'')} ref={menu} role="toolbar" aria-label="选区操作" onMouseDown={e=>e.preventDefault()}
      style={{maxWidth:menuWidth,left:Math.max(4,Math.min(frame.width-menuWidth-4,anchor.x+anchor.width/2-menuWidth/2)),
        top:clamp(anchor.y>offset+9?anchor.y-offset-6:anchor.y+anchor.height+9,frame.height-offset-4)}}>
      <Palette value={chosen} label="按颜色高亮并摘录" onChoose={c=>collect(c)}/>
      <div className="note-collect"><button type="button" onClick={()=>collect(chosen)}><Plus size={14}/>摘录</button>
      <button type="button" onClick={()=>collect(chosen,true)}><MessageSquareText size={14}/>摘录并评论</button>
      {!draft.area&&<button className="note-ask" type="button" onClick={()=>{
        onAsk({text:draft.text,first:draft.parts[0].page,last:draft.parts.at(-1)!.page})
        setDraft(undefined)
      }}><Sparkles size={14} aria-hidden="true"/>问 AI</button>}
      </div>
      <div className="note-utility">
      {!draft.area&&<button type="button" title="仅高亮原文" onClick={()=>collect(chosen,false,true)}><Highlighter size={15}/></button>}
      {!draft.area&&<button type="button" title="复制" onClick={()=>navigator.clipboard.writeText(draft.text).then(()=>setDraft(undefined)).catch(()=>error('无法复制，请检查剪贴板权限'))}><Copy size={15}/></button>}
      <button type="button" title="取消" onClick={()=>setDraft(undefined)}><X size={15}/></button></div>
    </div>}
  </div>,surface)
}
