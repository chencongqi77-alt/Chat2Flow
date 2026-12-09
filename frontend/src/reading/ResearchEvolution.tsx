import {useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject} from 'react'
import {BookOpen, ChevronDown, ChevronRight, ExternalLink, GitBranch, LocateFixed} from 'lucide-react'
import ReferenceLinks from './ReferenceLinks'
import {buildEvolutionTree, type EvolutionMilestone, type EvolutionStart} from './evolutionTree'
import {indexSurveyBranches, type Evolution, type useResearchEvolution} from './researchEvolutionData'
import {type useEvolutionSnapshot, type EvolutionNotes, type EvolutionProgress, type MilestoneNote} from './useEvolutionSnapshot'
import type {SurveyEvidence, SurveyMap, SurveyNode} from './surveyMap'
import {graphTone} from './surveyGraphTone'
import './research-evolution.css'
import './evolution-diagram.css'

type Props = {
  jobId:string
  notes:ReturnType<typeof useEvolutionSnapshot>
  evolution:ReturnType<typeof useResearchEvolution>
  map:SurveyMap
  onRefreshMap?:()=>void
  conceptId?:string|null
  paperId?:string
  onSelect:(node:SurveyNode|undefined,paperId?:string,focusId?:string)=>void
  onLocate:(page:number,blockIndex?:number,sectionId?:string)=>void
}
type Tree = ReturnType<typeof buildEvolutionTree>
const shortLabel = (label:string) => label.replace(/\s*[(（]§[\d.]+[)）]\s*$/,'').trim()

function startLabel(start:EvolutionStart) {
  if (start.year===null) return '起点年份待考'
  return (start.basis==='proposal' ? '原文记载首次提出于 ' : '综述所引最早文献 · ')+start.year
}

const surveyRoot = ':survey'
type Connector = {from:string; to:string; kind:'peer'|'path'|'child'; tone?:number; d:string}

// Round the corners of a shared stem in the gutter. This keeps the route clear
// of label boxes when a sibling group wraps across several physical rows.
function roundedFork(points:number[][]) {
  const stops=points.filter(([x,y],i)=>i===0 || x!==points[i-1][0] || y!==points[i-1][1])
  let d='M '+stops[0].join(' ')
  for(let i=1;i<stops.length-1;i++) {
    const [x,y]=stops[i], [px,py]=stops[i-1], [nx,ny]=stops[i+1]
    const radius=Math.min(9,Math.hypot(x-px,y-py)/2,Math.hypot(nx-x,ny-y)/2)
    d+=' L '+(x-Math.sign(x-px)*radius)+' '+(y-Math.sign(y-py)*radius)+
      ' Q '+x+' '+y+' '+(x+Math.sign(nx-x)*radius)+' '+(y+Math.sign(ny-y)*radius)
  }
  return d+' L '+stops.at(-1)!.join(' ')
}

function Connections({scope,map}:{scope?:string;map:SurveyMap}) {
  const svg=useRef<SVGSVGElement>(null)
  const [paths,setPaths]=useState<Connector[]>([])
  useLayoutEffect(()=>{
    const diagram=svg.current!.parentElement!
    const nodes=new Map(Array.from(diagram.querySelectorAll<HTMLElement>('[data-graph-node]'),
      card=>[card.dataset.graphNode!,card]))
    const measure=()=>{
      const bounds=diagram.getBoundingClientRect()
      if (!bounds.width) return
      const connections:Connector[]=[]
      for (const [to,card] of nodes) {
        const from=card.dataset.graphParent, parent=from && nodes.get(from)
        if (!from || !parent) continue
        const level=card.closest<HTMLElement>('.evo-level')!
        const slot=card.closest<HTMLElement>('.evo-slot')!
        const box=card.getBoundingClientRect(), origin=parent.getBoundingClientRect()
        const px=origin.left+origin.width/2-bounds.left,py=origin.bottom-bounds.top
        const tx=box.left+box.width/2-bounds.left,ty=box.top-bounds.top
        const mid=(py+level.getBoundingClientRect().top-bounds.top)/2
        const role=card.dataset.role
        const kind=role==='peer' ? 'peer' : role==='child' ? 'child' : 'path'
        const paired=getComputedStyle(level).getPropertyValue('--paired').trim()==='1'
        const flank=slot.parentElement?.classList.contains('evo-flank') ? slot.parentElement : undefined
        let d:string
        if ((paired && (kind==='peer' || kind==='child')) || (flank && flank.childElementCount>1)) {
          const left=tx<px, end=(left?box.right:box.left)-bounds.left
          const center=ty+box.height/2
          const flankBox=flank?.getBoundingClientRect()
          const gutter=paired || !flankBox ? px : (left ? flankBox.right+6 : flankBox.left-6)-bounds.left
          d=roundedFork([[px,py],[px,mid],[gutter,mid],[gutter,center],[end,center]])
        } else {
          d='M '+px+' '+py+' C '+px+' '+mid+' '+tx+' '+mid+' '+tx+' '+ty
        }
        const tone=card.dataset.tone
        connections.push({from,to,kind,d,tone:tone===undefined ? undefined : Number(tone)})
      }
      // Keep the selected lineage visible where several links share a stem.
      setPaths(connections.sort((a,b)=>Number(a.kind==='path')-Number(b.kind==='path')))
    }
    const observer=new ResizeObserver(measure)
    observer.observe(diagram)
    for (const card of nodes.values()) observer.observe(card)
    measure()
    return ()=>observer.disconnect()
  },[scope,map])
  return <svg className="evolution-lines" ref={svg} aria-hidden="true">{paths.map(edge=>
    <path key={edge.to} data-from={edge.from} data-to={edge.to} data-edge-kind={edge.kind}
      {...graphTone(edge.tone)} d={edge.d}/>)}</svg>
}
const sourceReasons:Record<string,string>={
  'insufficient':'现有引文不足以核对这项工作的具体贡献。',
  'no-evidence':'现有材料提供了文献归属，缺少可以核对具体贡献的原文。',
  'model-unavailable':'此部署未配置中文解读服务，已保留文献出处。',
}

function PointEvidence({id,point,note,branch,reason,onLocate}:{
  id:string;point:EvolutionMilestone;note?:MilestoneNote;branch?:string;reason?:string
} & Pick<Props,'onLocate'>) {
  const {work}=point
  const hasTitle=point.paper.title || work?.title || point.paper.findings?.[0]?.title
  const context=note?.context
  const contextSource=context?.source
  const quote=note?.quote || point.primarySource?.text || point.contributionSource?.text || point.source?.text || work?.quote
  const quotePage=note ? note.source : point.primarySource ? undefined : point.contributionSource || point.source
  const url=note ? note.url : point.primarySource?.url
  const page=work?.page ?? point.source?.page
  const locateSource=(source:SurveyEvidence)=>onLocate(source.page,source.blockIndex ?? undefined,source.sectionId)
  return <div id={id} className="evolution-evidence" role="region" aria-label="时间轴论文">
    {reason && Object.hasOwn(sourceReasons,reason) && <p className="evolution-source-reason">{sourceReasons[reason]}</p>}
    <span className="evolution-evidence-label">{hasTitle ? '论文原题' : '文献标识'}</span><h4>{point.title}</h4>
    {branch && <p className="evolution-evidence-branch">所属分支 · {branch}</p>}
    {quote && <>
      <span className="evolution-evidence-label">{url?'论文原文摘录':'综述原文摘录'}</span>
      <blockquote>{quote}</blockquote>
    </>}
    <div className="evolution-links">
      {quotePage && <button onClick={()=>locateSource(quotePage)}>说明出处 · 第 {quotePage.page} 页</button>}
      {url && <a href={url} target="_blank" rel="noreferrer">论文原文<ExternalLink size={12}/></a>}
    </div>
    {context?.quote && <>
      <span className="evolution-evidence-label">{contextSource ? '综述引用语境':'补充原文摘录'}</span>
      <blockquote>{context.quote}</blockquote>
      <div className="evolution-links">
        {contextSource && <button onClick={()=>locateSource(contextSource)}>查看综述第 {contextSource.page} 页</button>}
        {context.url && <a href={context.url} target="_blank" rel="noreferrer">查看补充来源<ExternalLink size={12}/></a>}
      </div>
    </>}
    <div className="evolution-links">
      {work && <ReferenceLinks reference={work}/>}
      {page!=null && <button onClick={()=>onLocate(page,work?.page ? work.blockIndex ?? undefined : point.source?.blockIndex ?? undefined,
        work?.page ? work.sectionId : point.source?.sectionId)}><LocateFixed size={13}/>回到原文第 {page} 页</button>}
    </div>
  </div>
}

function referenceLabel(point:EvolutionMilestone,position:number) {
  const number=String(point.work?.number ?? point.paper.number ?? '').match(/^\[?(\d+)\]?$/)
  return number ? '文献 ['+number[1]+']' : '本组文献 '+position
}


function TopicDiagram({map,index,node,tree,ancestorStarts,onTopic,onLocate}:{
  map:SurveyMap; index:ReturnType<typeof indexSurveyBranches>; node?:SurveyNode; tree?:Tree; ancestorStarts?:Map<string,EvolutionStart>
  onTopic:(node?:SurveyNode)=>void; onLocate:Props['onLocate']
}) {
  const levels=useMemo(()=>{
    const path=(node && index.paths.get(node.id)) || []
    return [undefined,...path].map((parent,i)=>({
      parent, selected:path[i], topics:parent ? map.nodes.filter(n=>n.parentId===parent.id) : index.roots,
    }))
  },[index,node,map])
  const rootLabel=shortLabel(map.rootLabel || map.title)
  const title=index.roots.some(n=>shortLabel(n.label)===rootLabel) ? map.title : rootLabel
  const childStarts=new Map(tree?.lanes.map(lane=>[lane.node.id,lane.start]))
  const start=tree?.rootStart
  function card(topic:SurveyNode,depth:number,role:'focus'|'ancestor'|'peer'|'child') {
    const tone=index.roots.indexOf(index.paths.get(topic.id)![0])
    const common={
      ...graphTone(tone),'data-graph-node':topic.id,'data-graph-parent':topic.parentId ?? surveyRoot,
      'data-role':role,'data-level':'branch','data-depth':depth,'data-origin':topic.origin,
    }
    if (role==='focus') return <h2 {...common} className="evolution-tree-root survey-graph-card"
      tabIndex={-1} data-focus-id={topic.id} aria-current="true">
      <GitBranch size={18} aria-hidden="true"/>
      <span><strong>{shortLabel(topic.label)}</strong>{start && <small>{startLabel(start)}</small>}</span>
      {start?.source && <button type="button"
        aria-label={start.basis==='proposal'?'核对首次提出的原文':'查看最早文献的引用位置'}
        title={start.basis==='proposal'?'核对首次提出的原文':'查看最早文献的引用位置'}
        onClick={()=>{const e=start.source!; onLocate(e.page,e.blockIndex ?? undefined,e.sectionId)}}>
        <LocateFixed size={13}/></button>}
    </h2>
    const since=role==='child' ? childStarts.get(topic.id) : undefined
    const isImmediatePeer=role==='peer' && depth===levels.length-1
    const origin=role==='ancestor' && ancestorStarts?.get(topic.id)
    const originHint=origin && origin.year!==null ? startLabel(origin) : undefined
    return <button type="button" {...common} className={'survey-graph-card'+(role==='child'?' evolution-child':'')}
      title={originHint} aria-description={originHint}
      data-tree-ancestor={role==='ancestor' ? topic.id : undefined}
      data-tree-peer={isImmediatePeer ? topic.id : undefined}
      data-tree-context={role==='peer' && !isImmediatePeer ? topic.id : undefined}
      data-tree-branch={role==='child' ? topic.id : undefined}
      aria-label={(role==='child'?'展开分支：':role==='ancestor'?'回到上级主题：':'切换主题：')+topic.label}
      onClick={()=>onTopic(topic)}>
      <span>{shortLabel(topic.label)}{since && since.year!==null && <small>{startLabel(since)}</small>}</span>
      {role==='child' && <ChevronRight size={13} aria-hidden="true"/>}
    </button>
  }
  return <section className={'evolution-map '+(node?'is-focused':'is-overview')} aria-label="演进主题">
    <div className="evolution-diagram">
      <Connections scope={node?.id} map={map}/>
      <div className="evo-level evo-root-level" data-depth={0}>
        <button className={'survey-graph-card'+(!node?' evolution-tree-root':'')} type="button"
          data-tree-root="" data-graph-node={surveyRoot} data-role="survey" data-level="root" data-depth={0}
          data-current={!node || undefined} onClick={()=>onTopic()} aria-label={node?'回到综述全篇':title}>
          <BookOpen size={node ? 14 : 18} aria-hidden="true"/><strong>{title}</strong>
        </button>
      </div>
      {levels.map(({parent,selected,topics},i)=>{
        if (!topics.length) return null
        const depth=i+1, position=selected ? topics.indexOf(selected) : -1
        function slot(topic:SurveyNode,role:'focus'|'ancestor'|'peer'|'child') {
          return <div className={'evo-slot slot-'+role} key={topic.id}>{card(topic,depth,role)}</div>
        }
        return <div key={parent?.id ?? surveyRoot} className={'evo-level '+(selected?'evo-path-level':'evo-child-level')}
          data-depth={depth} data-count={topics.length} data-many={topics.length>4 || undefined}
          style={{'--child-columns':topics.length} as CSSProperties}>
          {selected ? <>
            <div className="evo-flank flank-before">{topics.slice(0,position).map(n=>slot(n,'peer'))}</div>
            {slot(selected,selected.id===node?.id ? 'focus' : 'ancestor')}
            <div className="evo-flank flank-after">{topics.slice(position+1).map(n=>slot(n,'peer'))}</div>
          </> : topics.map(n=>slot(n,'child'))}
        </div>
      })}
    </div>
  </section>
}

function Chronology({tree,scope,notes,sourceOnly,paperId,viewport,onLocate,onPaper,onClearPaper}:{
  tree:Tree;scope:string;notes:EvolutionNotes;sourceOnly:Record<string,string>;viewport:RefObject<HTMLDivElement|null>
  onPaper:(point:EvolutionMilestone)=>void;onClearPaper:()=>void
} & Pick<Props,'paperId'|'onLocate'>) {
  const listId=useId()
  const [year,setYear]=useState<number>()
  const [expanded,setExpanded]=useState(new Set<number|null>())
  const groups=tree.chronology
  const selectedGroup=paperId ? groups.find(g=>g.items.some(item=>item.point.id===paperId)) : undefined
  if (selectedGroup && year!==undefined && selectedGroup.year!==year) setYear(undefined)
  useLayoutEffect(()=>{
    if(paperId) viewport.current?.querySelector('[data-reference-id][aria-current="true"]')?.scrollIntoView({block:'nearest'})
  },[groups,paperId,viewport])
  function chooseYear(next?:number) {
    if(paperId) onClearPaper()
    setYear(next===year ? undefined : next)
  }
  const dated=groups.filter(g=>g.year!==null)
  const events=groups.slice()
  if (tree.rootStart.basis==='proposal' && tree.rootStart.year!==null && !events.some(g=>g.year===tree.rootStart.year)) {
    events.push({year:tree.rootStart.year,items:[]})
    events.sort((a,b)=>(a.year ?? Infinity)-(b.year ?? Infinity))
  }
  return <section className="evolution-chronology" aria-label="当前主题的研究演进">
    <header><h3>研究演进</h3>
      {dated.length>0 && <span>{dated[0].year}{dated.length>1 && ' – '+dated.at(-1)!.year}</span>}
      {year!==undefined && <button onClick={()=>chooseYear()}>全部年份</button>}
    </header>
    {!events.length && <p className="evolution-message">当前主题尚无可定位的代表文献。</p>}
    {events.filter(g=>year===undefined || g.year===year).map(group=>{
      const open=expanded.has(group.year)
      const explained=group.items.filter(({point})=>Object.hasOwn(notes,point.id))
      const sources=group.items.filter(({point})=>Object.hasOwn(sourceOnly,point.id))
      const cards=explained.filter(({point},i)=>open || i<2 || point.id===paperId)
      const citations=[...sources.entries()].filter(([i,{point}])=>open || i<2 || point.id===paperId)
      const activeSource=sources.find(({point})=>point.id===paperId)
      const hidden=group.items.length-cards.length-citations.length
      const detailsId=(id:string)=>listId+'-'+encodeURIComponent(id)+'-source'
      return <section className="evolution-year-row" key={group.year ?? 'undated'} data-year={group.year ?? 'undated'}>
        <div className="evolution-year-label">{group.year===null ? <small>年份待考</small> :
          <button onClick={()=>chooseYear(group.year!)} title={'筛选 '+group.year+' 年'} aria-pressed={year===group.year}
            data-choose-year={group.year}>{group.year}</button>}</div>
        <div className="evolution-year-points">
          {tree.rootStart.basis==='proposal' && group.year===tree.rootStart.year && <p className="evolution-proposal">原文记载主题首次提出</p>}
          {cards.map(({point,lane})=>{
            const active=paperId===point.id, note=notes[point.id]
            const captionId=listId+'-'+encodeURIComponent(point.id)+'-caption'
            return <article className="evolution-point" key={point.id}>
              <button type="button" className="evolution-paper" aria-label={note.headline}
                data-reference-id={point.id} aria-current={active || undefined} aria-expanded={active}
                aria-describedby={captionId} aria-controls={active ? detailsId(point.id) : undefined}
                onClick={()=>active ? onClearPaper() : onPaper(point)}>
                <span className="evolution-paper-heading"><strong>{note.headline}</strong><ChevronRight size={14} aria-hidden="true"/></span>
                <span id={captionId} className="evolution-contribution">{note.text}</span>
                {point.landmark && <span className="evolution-point-meta"><span>综述标注的代表作</span></span>}
              </button>
              {active && <PointEvidence id={detailsId(point.id)} point={point} note={note}
                branch={lane.node.id!==scope ? shortLabel(lane.label) : undefined} onLocate={onLocate}/>}
            </article>
          })}
          {citations.length>0 && <div className="evolution-source-group" role="group" aria-label="仅保留出处的文献">
            <span className="evolution-source-label">仅保留出处</span>
            <div className="evolution-source-chips">{citations.map(([i,{point}])=>{
              const active=paperId===point.id
              const label=referenceLabel(point,i+1)
              return <button type="button" key={point.id} data-source-only data-reference-id={point.id}
                aria-expanded={active} aria-current={active || undefined} aria-controls={active ? detailsId(point.id) : undefined}
                onClick={()=>active ? onClearPaper() : onPaper(point)}>
                <BookOpen size={12} aria-hidden="true"/>{label}
              </button>
            })}</div>
            {activeSource && <PointEvidence id={detailsId(activeSource.point.id)} point={activeSource.point} reason={sourceOnly[activeSource.point.id]}
              branch={activeSource.lane.node.id!==scope ? shortLabel(activeSource.lane.label) : undefined}
              onLocate={onLocate}/>}
          </div>}
          {(open || hidden>0) && <button className="evolution-more" type="button" data-year-more
            aria-expanded={open} onClick={()=>setExpanded(prev=>{
              const next=new Set(prev)
              if(open) next.delete(group.year)
              else next.add(group.year)
              return next
            })}>{open ? '收起文献' : '查看其余 '+hidden+' 篇'}<ChevronDown size={12}/></button>}
        </div>
      </section>
    })}
  </section>
}

function Preparation({title,message,progress,action,failed}:{title:string;message:string;progress?:EvolutionProgress
  action?:{label:string;run:()=>void};failed?:boolean}) {
  return <div className="evolution-preparation" role={failed?'alert':'status'}>
    <GitBranch size={23} aria-hidden="true"/>
    <h2>{title}</h2>
    <p>{message}</p>
    {progress && <>
      <progress aria-label="研究演进生成进度" value={progress.total ? progress.processed : undefined} max={progress.total || 1}/>
      <div className="evolution-progress-count">
        {progress.total>0 ? '已核对 '+progress.processed+' / '+progress.total+' 篇文献' : '正在核对综述的文献范围'}
      </div>
    </>}
    {action && <button type="button" onClick={action.run}>{action.label}</button>}
  </div>
}

export default function ResearchEvolution({jobId,map,evolution,notes,conceptId,paperId,onSelect,onLocate,onRefreshMap}:Props) {
  const {snapshot,retry,reread}=notes
  const differentMap=!!snapshot.mapVersion && snapshot.mapVersion!==map.mapVersion
  const refresh=useEffectEvent(()=>onRefreshMap?.())
  const refreshFor=useRef('')
  useEffect(()=>{
    const key=jobId+':'+snapshot.mapVersion
    if (differentMap && key!==refreshFor.current) {
      refreshFor.current=key
      refresh()
    }
  },[jobId,snapshot.mapVersion,differentMap])
  const missingOutcome=useMemo(()=>{
    if (snapshot.status!=='ready' || !evolution.data) return false
    const missing=({id}:{id:string})=>!Object.hasOwn(snapshot.notes,id) && !Object.hasOwn(snapshot.sourceOnly ?? {},id)
    return evolution.data.works.some(missing) || !!evolution.data.undatedWorks?.some(missing)
  },[snapshot,evolution.data])
  const ready=snapshot.status==='ready' && !differentMap && !missingOutcome && !!evolution.data && !evolution.error
  const index=useMemo(()=>indexSurveyBranches(map),[map])
  const node=conceptId ? index.byId.get(conceptId) : undefined
  const tree=useMemo(()=>ready && node && evolution.data ? buildEvolutionTree(map,evolution.data,node.id) : undefined,[ready,map,evolution.data,node])
  const [origins,setOrigins]=useState<{map:SurveyMap;data?:Evolution;dates:Map<string,EvolutionStart>}>()
  const ancestorStarts=origins?.map===map && origins.data===evolution.data ? origins.dates : undefined
  const viewport=useRef<HTMLDivElement>(null)
  const navigated=useRef(false)
  const hasSelectedPaper=useEffectEvent(()=>!!paperId)
  useLayoutEffect(()=>{
    const frame=viewport.current
    const focus=frame?.querySelector<HTMLElement>('.evolution-tree-root')
    if (!frame || !focus) return
    if (!hasSelectedPaper()) {
      const view=frame.getBoundingClientRect(), box=focus.getBoundingClientRect()
      if (!node) frame.scrollTop=0
      else if (box.bottom>view.bottom-14) frame.scrollTop+=box.bottom-view.bottom+14
      else if (box.top<view.top+14) frame.scrollTop+=box.top-view.top-14
    }
    if (navigated.current) focus.focus({preventScroll:true})
    navigated.current=false
  },[node,ready])
  function onTopic(next?:SurveyNode) {
    if (next?.id===node?.id) return
    if (node && tree) {
      const dates=new Map(ancestorStarts)
      dates.set(node.id,tree.rootStart)
      setOrigins({map,data:evolution.data,dates})
    }
    navigated.current=true
    onSelect(next)
  }
  function preparation() {
    if (differentMap) return <Preparation title="正在同步综述导图" message="本次研究演进对应更新后的导图，版本一致后即可查看。"
      action={onRefreshMap && {label:'重新读取综述导图',run:onRefreshMap}}/>
    if (snapshot.status==='failed') return <Preparation failed title="研究演进尚未生成" message={snapshot.message || '整理文献时中断，可重新生成整篇研究演进。'}
      action={{label:'重新生成研究演进',run:retry}}/>
    if (snapshot.status==='disconnected') return <Preparation failed title="暂时无法读取研究演进" message={snapshot.message}
      action={{label:'重新读取研究演进',run:reread}}/>
    if (evolution.error) return <Preparation failed title="暂时无法读取文献信息" message={evolution.error} action={{label:'重试',run:evolution.retry}}/>
    if (missingOutcome) return <Preparation failed title="研究演进与当前文献不一致" message="部分导图文献缺少对应的核验结果，请重新读取整篇研究演进。"
      action={{label:'重新读取研究演进',run:()=>{onRefreshMap?.();evolution.retry();reread()}}}/>
    if (snapshot.status==='loading') return <Preparation title="正在读取研究演进" message="正在确认这篇综述的整理状态。"/>
    if (snapshot.status==='ready') return <Preparation title="正在读取文献年份" message="整篇解读已就绪，正在匹配导图中的文献与发表年份。"/>
    return <Preparation title="正在整理整篇研究演进" message="逐篇核对文献出处与中文解读，全部完成后会一并展示。你可以先阅读原文或综述导图。"
      progress={snapshot.progress ?? {total:0,processed:0,explained:0,sourceOnly:0}}/>
  }
  const primary=node && index.paths.get(node.id)?.[0]
  return <section className="research-evolution survey-graph-theme" {...graphTone(primary ? index.roots.indexOf(primary) : undefined)}
    aria-label="研究演进时间轴"><div className="evolution-scroll survey-graph-surface" ref={viewport}>
    {ready ? <>
      <TopicDiagram map={map} index={index} node={node} tree={tree} ancestorStarts={ancestorStarts} onTopic={onTopic} onLocate={onLocate}/>
      {node && tree && <Chronology key={node.id} scope={node.id} tree={tree} notes={snapshot.notes} sourceOnly={snapshot.sourceOnly ?? {}} viewport={viewport}
        paperId={paperId} onLocate={onLocate}
        onClearPaper={()=>onSelect(node)} onPaper={point=>onSelect(point.owner,point.id,node.id)}/>}
      {!node && !index.roots.length && <p className="evolution-message">这篇综述尚无可展开的主题。</p>}
    </> : preparation()}
  </div></section>
}
