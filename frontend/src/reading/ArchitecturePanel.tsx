import {useEffect,useRef,useState,Fragment} from 'react'
import {ArrowUpRight,BookOpen,Check,ChevronDown,ChevronRight,Expand,FileText,LocateFixed,NotebookPen,Plus,X} from 'lucide-react'
import {paperNodeKey} from '../graphInteractions'
import type {SurveyEvidence} from './surveyMap'
import type {PageBox} from './ReadingCitations'

type Spot={id:string;label:string;box:PageBox}
export type ReadingFigure={kind:'figure'|'table';number:string;page:number;caption:string;shortCaption?:string;crop?:PageBox;anchor?:string;asset:string;match:string;box?:PageBox;blockIndex?:number;sectionId?:string;spots:Spot[];observations?:string[]}
type Related={id:string;paper?:string;sectionId?:string;blockIndex?:number;label:string;kind:string;text:string;page?:number;tone?:number}
type Claim={kind?:string;heading?:string;text:string;sources:SurveyEvidence[]}
type Guide={title:string;original?:string;names?:Record<string,string>;section?:string;page?:number;crumbs?:{id:string;label:string}[];lead:string;citation?:{number:number;shared:boolean};why?:string;deep?:string[];relationHeading?:string;whyHeading?:string;relationFirst?:boolean;v1?:boolean;claims?:Claim[];overview?:Claim}
const partNames={lead:'导读',contrast:'节点区别',figure:'原图说明'} as const
type Part=keyof typeof partNames
type PartState='generated'|'pending'|'excerpt'|'no-evidence'|'no-figure'|'not-applicable'
export type PanelData={scope:string;title:string;parent?:string;chapterId?:string;sourceMode:'excerpts'|'verified'|'local'|'reviewed';summary:string;guide?:Guide;figures:ReadingFigure[];related:Related[];passages:SurveyEvidence[];parts?:Record<Part,PartState>;partSources?:Partial<Record<Part,SurveyEvidence[]>>}
export type ArchitectureSelection={key:string;title:string;text:string;sourcePage:number;figure?:ReadingFigure}
export type NoteProgress=Record<string,'saving'|'saved'|'failed'>
type Detail={text:string;sources:SurveyEvidence[]}
export type PanelActions={onChoose:(id:string,paper?:string)=>void;onPreview:(key:string|null)=>void;onLocate:(s:SurveyEvidence,box?:PageBox)=>void;onNote:(s:ArchitectureSelection)=>void;onOpenNotes:()=>void;onNames:(names:Record<string,string>)=>void;noteProgress:NoteProgress}
const name=(f:ReadingFigure)=>(f.kind==='table'?'表 ':'图 ')+f.number
const source=(f:ReadingFigure):SurveyEvidence=>({kind:f.kind,page:f.page,text:f.caption,sectionId:f.sectionId||'',blockIndex:f.blockIndex??null})
const key=(r:Related)=>r.paper?paperNodeKey(r.id,r.paper):'concept:'+r.id
const destination=(r:Related)=>r.sectionId&&!r.id.startsWith('ar-section:')&&r.page
  ?JSON.stringify([r.sectionId,r.page,r.blockIndex]):key(r)
const clean=(s:string)=>s.replace(/([a-z])-\s+(?=[a-z])/g,'$1').replace(/\s+/g,' ').trim()
const bold=(s:string)=>s.split(/(\*\*[^*]+\*\*)/g).map((w,i)=>w.startsWith('**')?<strong key={i}>{w.slice(2,-2)}</strong>:w)
export default function ArchitecturePanel({data,jobId,text,details=[],actions,children,selectedId,generating=false}:{
  data:PanelData;jobId:string;text?:string;details?:Detail[];actions:PanelActions;children:React.ReactNode;selectedId?:string;generating?:boolean
}){
  const [choice,choose]=useState(0),[hot,setHot]=useState<string|null>(null),[broken,setBroken]=useState<string[]>([])
  const [zoom,setZoom]=useState(false),[ratios,setRatios]=useState<Record<string,number>>({})
  const modal=useRef<HTMLDialogElement>(null),root=useRef<HTMLDivElement>(null)
  const {onPreview}=actions, fig=data.figures[choice], guide=data.guide
  const first=data.passages[0], pg=guide?.page||first?.page||fig?.page
  const title=guide?.title||data.title,lead=guide?.lead||text||data.summary
  const entryKey=JSON.stringify([jobId,data.title,selectedId||'',fig?.asset||'']),saved=actions.noteProgress[entryKey]
  const busy=Object.values(actions.noteProgress).includes('saving')
  const {onNames}=actions
  useEffect(()=>{
    if(guide?.names){onNames(guide.names);return}
    if(!guide)return
    const pairs=data.related.filter(r=>!r.paper&&/\p{Script=Han}/u.test(r.label)).map(r=>['concept:'+r.id,r.label])
    if(selectedId||data.scope==='全篇总览')pairs.push([selectedId?'concept:'+selectedId:'root',title])
    onNames(Object.fromEntries(pairs))
  },[guide,data,selectedId,title,onNames])
  useEffect(()=>{root.current?.querySelector('.ar-sheet')?.scrollTo(0,0);return ()=>onPreview(null)},[onPreview])
  function preview(k:string|null){setHot(k);onPreview(k)}
  function go(id:string,paper?:string){preview(null);modal.current?.close();actions.onChoose(id,paper)}
  function showFigure(){setZoom(false);modal.current?.showModal()}
  function locate(f:ReadingFigure){modal.current?.close();actions.onLocate(source(f),f.box)}
  const toOriginal=()=>{const anchor=leadClaim?.sources[0]||data.partSources?.lead?.[0]||first;if(anchor && anchor.page===pg)actions.onLocate(anchor);else if(pg)actions.onLocate({page:pg,kind:'text',sectionId:'',text:title,blockIndex:null})}
  function image(f:ReadingFigure,full:boolean){
    const focus=f.spots.find(s=>s.id===selectedId)?.box
    let area=f.crop||[0,0,1,1]
    if(!f.crop&&focus&&f.spots.length>1){
      const w=Math.min(1,Math.max(.54,focus[2]-focus[0]+.28)),h=Math.min(1,Math.max(.56,focus[3]-focus[1]+.26))
      const x=Math.max(0,Math.min(1-w,(focus[0]+focus[2]-w)/2)),y=Math.max(0,Math.min(1-h,(focus[1]+focus[3]-h)/2))
      area=[x,y,x+w,y+h]
    }
    const [x,y,r,b]=full?[0,0,1,1]:area,w=r-x,h=b-y
    return <div className="ar-photo" style={{aspectRatio:(ratios[f.asset]||1.72)*w/h}} onClick={!full?showFigure:undefined}>
      <img src={'/api/jobs/'+encodeURIComponent(jobId)+'/assets/'+encodeURIComponent(f.asset)} alt={name(f)+' '+f.caption}
        style={{position:'absolute',width:100/w+'%',maxWidth:'none',left:-x*100/w+'%',top:-y*100/h+'%'}}
        onLoad={e=>{const ratio=e.currentTarget.naturalWidth/e.currentTarget.naturalHeight;setRatios(v=>v[f.asset]===ratio?v:{...v,[f.asset]:ratio})}}
        onError={()=>setBroken(prev=>prev.includes(f.asset)?prev:[...prev,f.asset])}/>
      {f.spots.map((s,i)=>{
        const [l,t,rr,bb]=s.box,k='concept:'+s.id
        if(rr<=x||bb<=y||l>=r||t>=b)return null
        return <button key={s.id+i} type="button" className={'ar-spot'+(f.spots.some((other,j)=>j!==i&&other.id===s.id)?' ar-multi':'')+(hot===k?' is-hot':'')+((f.anchor||selectedId)===s.id?' is-current':'')}
          style={{left:(Math.max(l,x)-x)*100/w+'%',top:(Math.max(t,y)-y)*100/h+'%',width:(Math.min(rr,r)-Math.max(l,x))*100/w+'%',height:(Math.min(bb,b)-Math.max(t,y))*100/h+'%'}}
          aria-label={'图中定位 '+s.label} title={s.label} onMouseEnter={()=>preview(k)} onMouseLeave={()=>preview(null)}
          onFocus={()=>preview(k)} onBlur={()=>preview(null)} onClick={e=>{e.stopPropagation();go(s.id)}}/>
      })}
    </div>
  }
  const original=guide?.original&&guide.original!==title?guide.original:''
  const relationFirst=guide?.relationFirst??(data.scope==='全篇总览'||data.scope==='研究方向')
  const related=data.related.filter((r,i,rows)=>rows.findIndex(other=>destination(other)===destination(r))===i)
  const relations=!!related.length&&<section className="ar-relations"><h3>{guide?.relationHeading||(data.scope==='全篇总览'?'各个方向如何关联':'关联节点与文献')}
    {fig&&data.related.some(r=>fig.spots.some(s=>s.id===r.id))&&<small>悬停对照原图</small>}</h3>
    {related.map((r,i)=><button type="button" key={destination(r)} data-ar-target={key(r)} className={hot===key(r)?'is-hot':''}
      onMouseEnter={()=>preview(key(r))} onMouseLeave={()=>preview(null)} onFocus={()=>preview(key(r))} onBlur={()=>preview(null)}
      onClick={()=>r.sectionId&&!r.id.startsWith('ar-section:')&&r.page?actions.onLocate({sectionId:r.sectionId,blockIndex:r.blockIndex??null,page:r.page,text:r.text,kind:'text'}):go(r.id,r.paper)}>
      <span className={'ar-index tone-'+(r.tone??(data.scope==='全篇总览'?i%3:1))}>{i+1}</span><span className="ar-relation-copy"><b>{r.label}</b><span>{clean(r.text)||r.kind}</span></span><ArrowUpRight size={14}/></button>)}
    </section>
  const explain=guide?.why&&<section className="ar-why"><h3>{guide.whyHeading||(fig?.kind==='table'?'怎样读这张表':'怎样读这张图')}</h3><p>{bold(guide.why)}</p></section>
  const extra=guide?.deep||[]
  const claims=guide?.claims||[],leadClaim=claims.find(c=>c.kind==='lead')
  const visibleClaims=claims.filter(c=>c.kind!=='lead'&&c.kind!=='detail'&&(c.kind!=='figure'||fig&&c.sources.some(s=>s.kind===fig.kind&&s.page===fig.page&&clean(s.text)===clean(fig.caption))))
  const deeper=[...(guide?.overview?[{...guide.overview,heading:'回到全篇看这个分支'}]:[]),...claims.filter(c=>c.kind==='detail')]
  function proof(c?:Pick<Claim,'sources'>){
    if(!c?.sources?.length)return null
    return <details className="ar-proof"><summary>核对依据 · 第 {Array.from(new Set(c.sources.map(s=>s.page))).join('、')} 页</summary>
      {c.sources.map((s,i)=><div key={i}><blockquote>{clean(s.text)}</blockquote><button type="button" onClick={()=>actions.onLocate(s)}><LocateFixed size={12}/>{s.kind==='text'?'原文':s.kind==='table'?'表格':'原图'} · 第 {s.page} 页</button></div>)}</details>
  }
  const study=(c:Claim)=><section className="ar-study" key={c.kind||c.heading}><h3>{c.heading}</h3><p>{bold(c.text)}</p>{proof(c)}</section>
  function status(part:Part,state:PartState){
    if(part==='figure'&&choice!==0)return '仅供对照'
    if(state==='generated')return '已生成'
    if(state==='pending')return generating?'生成中':'待生成'
    if(state==='excerpt')return part==='contrast'?'原文对照':'可看原文'
    if(state==='not-applicable')return '不适用'
    if(state==='no-figure')return '无对应图表'
    return part==='contrast'?'缺对照依据':part==='figure'?'缺读图依据':'缺正文依据'
  }
  const cite=guide?.citation
  const citationNote=cite?`综述正文 [${cite.number}]${cite.shared?' 与其他文献共同支撑这段论述。':' 在此处被单独引用。'}`:''
  const noteText=guide?.v1?[...(leadClaim?[]:[lead]),...[...(leadClaim?[leadClaim]:[]),...visibleClaims,...deeper].map(c=>c.text+'（第 '+Array.from(new Set(c.sources.map(s=>s.page))).join('、')+' 页）'),citationNote].filter(Boolean).join('\n\n'):[lead,guide?.why].filter(Boolean).join('\n')
  return <div className="ar-content" ref={root}><div className="ar-sheet">
    <div className="ar-context"><div>{guide?.crumbs?.length?guide.crumbs.map(c=><Fragment key={c.id}><button onClick={()=>go(c.id)}>{c.id?c.label:'全篇'}</button><ChevronRight size={12}/></Fragment>):<><BookOpen size={13}/>{guide?.section?'原文':'全篇总览'===data.scope?'全篇总览':data.scope}</>}
      {guide?.section&&<span>{guide.section==='论文'?'代表论文':'§'+guide.section}</span>}</div>
      {pg&&<button onClick={toOriginal}><LocateFixed size={13}/>定位原文</button>}</div>
    <h2 className="architecture-title">{title}</h2>{original&&<div className="ar-original">{original}</div>}
    {data.parts&&<dl className="ar-part-states" aria-label="分项解读状态" aria-live="polite">
      {(Object.keys(partNames) as Part[]).map(k=><div key={k}><dt>{partNames[k]}</dt><dd>{status(k,data.parts![k])}</dd></div>)}
    </dl>}
    <p className="ar-lead architecture-note">{bold(lead)}</p>
    {citationNote&&<p className="ar-citation-note">{citationNote}</p>}
    {proof(leadClaim||(data.partSources?.lead?{sources:data.partSources.lead}:undefined))}
    {fig&&<figure className="ar-figure">
      <div className={'ar-frame'+(data.scope==='全篇总览'?' is-overview':'')}>{broken.includes(fig.asset)?<button onClick={()=>locate(fig)}>图像暂不可用，查看原页</button>:image(fig,false)}
        {!broken.includes(fig.asset)&&<button className="ar-enlarge" aria-label="放大原图" onClick={showFigure}><Expand size={15}/></button>}</div>
      <figcaption><strong>{name(fig)}{fig.crop&&(fig.crop[2]-fig.crop[0]<.85)?' · 局部':''}</strong><span>{fig.shortCaption||fig.match}</span><button onClick={()=>locate(fig)}>第 {fig.page} 页 <ArrowUpRight size={11}/></button>
      <button className="ar-full" onClick={showFigure}>查看原图</button></figcaption>
      {data.figures.length>1&&<details className="ar-alternatives"><summary>其他相关图表 · {data.figures.length-1}</summary><div>{data.figures.map((f,i)=><button key={f.asset+f.number} aria-pressed={i===choice} onClick={()=>{choose(i);preview(null)}}>{name(f)} · 第 {f.page} 页</button>)}</div></details>}
      {fig.match==='上级主题参考图'&&<small>此图说明上级主题，当前方法的依据见正文。</small>}
      {!!fig.observations?.length&&<details className="ar-proof"><summary>图像模型识别的关系 · {fig.observations.length}</summary><ul>{fig.observations.map(s=><li key={s}>{s}</li>)}</ul><button type="button" onClick={showFigure}>放大原图核对</button></details>}
      <dialog ref={modal} className={'ar-modal'+(zoom?' is-zoom':'')} onClose={()=>preview(null)} onClick={e=>{if(e.target===e.currentTarget)modal.current?.close()}} aria-label="论文原图">
        <div className="ar-modal-head"><strong>{name(fig)} · {fig.shortCaption||'论文原图'}</strong><span/><button onClick={()=>setZoom(!zoom)}>{zoom?'适应窗口':'放大细节'}</button><button onClick={()=>locate(fig)}>查看原页</button><button aria-label="关闭原图" onClick={()=>modal.current?.close()}><X size={18}/></button></div>
        <div className="ar-viewer">{image(fig,true)}</div><p className="ar-caption">{fig.caption}</p></dialog>
    </figure>}
    {choice===0&&data.partSources?.figure&&<section className="ar-study"><h3>原图与正文对照</h3>{proof({sources:data.partSources.figure})}</section>}
    {visibleClaims.map(study)}{relationFirst?relations:explain}
    {guide?.v1&&deeper.length>0&&<details className="ar-more"><summary>展开深入解读 <ChevronDown size={15}/></summary>{deeper.map(study)}</details>}
    {!guide?.v1&&(extra.length>0||details.length>0||data.passages.length>1||relationFirst&&explain)&&<details className="ar-more"><summary>展开深入解读 <ChevronDown size={15}/></summary>
      {relationFirst&&explain}{extra.map((s,i)=><p key={i}>{i===0&&/^以.+为例|^例如|^假设/.test(s)&&<strong>教学举例　</strong>}{bold(s)}</p>)}{!extra.length&&(details.length?details.map(d=><p key={d.text}>{d.text}</p>):data.passages.slice(1).map(s=><p key={s.text}>{clean(s.text)}</p>))}</details>}
    {!relationFirst&&relations}{children}
    {!text&&!guide&&first&&<details className="ar-more"><summary>原文摘读 <ChevronDown size={15}/></summary>{data.passages.map(s=><div key={s.text}><p>{clean(s.text)}</p><button className="ar-page" onClick={()=>actions.onLocate(s)}><FileText size={12}/>第 {s.page} 页</button></div>)}</details>}
    </div><footer className="ar-bottom"><button type="button" className="ar-open-note" onClick={actions.onOpenNotes}><NotebookPen size={16}/>阅读笔记</button>
      <button className="ar-add-note" type="button" disabled={busy||saved==='saved'} onClick={()=>saved==='failed'?actions.onOpenNotes():actions.onNote({key:entryKey,title,text:noteText.replaceAll('**',''),sourcePage:pg||1,figure:fig})}>{saved==='saved'?<Check size={16}/>:<Plus size={16}/>}
        {saved==='saved'?'已加入笔记':saved==='saving'?'正在保存…':saved==='failed'?'打开笔记检查保存':'加入笔记'}</button></footer></div>
}
