import {useEffectEvent, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {BookOpen, ChevronDown, ChevronRight, FileText, GitFork} from 'lucide-react'
import {RoadmapTools, useRoadmapNodes, type RoadmapViewport} from './RoadmapCamera'
import type {ReferenceSource} from './reference'
import {originLabel, paperOrigin, surveyPaperDetails, type SurveyMap, type SurveyNode} from './surveyMap'
import {paperNodeKey} from '../graphInteractions'
import {graphTone} from './surveyGraphTone'
import './citation-roadmap.css'

type Props = {
  title:string
  map:SurveyMap
  names?:Record<string,string>
  references?:Record<string,ReferenceSource>
  selectedId?:string|null
  previewNode?:string|null
  paperId?:string
  onSelect:(node:SurveyNode|undefined,paperId?:string)=>void
}

type NodeLayout = ReturnType<typeof useRoadmapNodes>
type Anchor = {key:string; left:number; right:number; middleY:number}
type Connection = {source:Anchor; target:Anchor; tone:number}

function Connections({expanded,map,selectedId,offsets,previewNode,activeKey}:{
  expanded:Set<string>; map:SurveyMap; selectedId?:string|null; offsets:NodeLayout['offsets'];previewNode?:string|null;activeKey:string
}) {
  const [connections,setConnections] = useState<Connection[]>([])
  const currentOffset = useEffectEvent((key:string) => offsets.get(key))
  const svg = useRef<SVGSVGElement>(null)
  useLayoutEffect(() => {
    const canvas = svg.current!.parentElement!
    const root = canvas.querySelector<HTMLElement>('.roadmap-title')!
    const nodes = Array.from(canvas.querySelectorAll<HTMLElement>('[data-concept], [data-reference-id]'))
    const paperColumn = canvas.querySelector<HTMLElement>(':scope > [data-paper-group]')
    const selected = selectedId && canvas.querySelector<HTMLElement>(`[data-concept="${CSS.escape(selectedId)}"]`)
    function measure() {
      const matrix = svg.current?.getScreenCTM()
      if (!matrix?.a || !matrix.d) return
      const {a,d,e,f} = matrix
      if (paperColumn && selected) {
        // Anchor the list to the automatic layout, independently of any dragged card.
        const leafY = selected.offsetTop + selected.offsetHeight/2
        const offset = Math.round(Math.max(0,leafY-Math.min(140,paperColumn.offsetHeight/2)))
        if (paperColumn.style.marginTop!==offset+'px') paperColumn.style.marginTop=offset+'px'
      }
      // Measure once per layout change. Pointer movement only adds offsets to the saved endpoints.
      function anchor(el:HTMLElement):Anchor {
        const key = el.dataset.graphNode!
        const delta = currentOffset(key)
        const box = el.getBoundingClientRect()
        const left = (box.left-e)/a - (delta?.x ?? 0)
        return {key,left,right:left+box.width/a,
          middleY:(box.top+box.height/2-f)/d - (delta?.y ?? 0)}
      }
      const parents = new Map([['',anchor(root)]])
      const links:Connection[] = []
      for (const el of nodes) {
        const target = anchor(el)
        if (el.dataset.concept) parents.set(el.dataset.concept,target)
        const source = parents.get(el.dataset.parent ?? '')
        if (source) links.push({source,target,tone:Number(el.closest('[data-tone]')?.getAttribute('data-tone') ?? 0)})
      }
      setConnections(links)
    }
    const observer = new ResizeObserver(measure)
    for (const el of [canvas,root,...nodes]) observer.observe(el)
    measure()
    return () => observer.disconnect()
  },[expanded,map,selectedId])

  const paths = new Map<number,string>()
  const anchors=new Map<string,Anchor>()
  for (const {source,target,tone} of connections) {
    anchors.set(source.key,source);anchors.set(target.key,target)
    const from = offsets.get(source.key), to = offsets.get(target.key)
    const x1 = source.right+(from?.x ?? 0), x2 = target.left+(to?.x ?? 0)
    const y1 = source.middleY+(from?.y ?? 0), y2 = target.middleY+(to?.y ?? 0)
    paths.set(tone,(paths.get(tone) ?? '')+`M ${x1} ${y1} H ${(x1+x2)/2} V ${y2} H ${x2} `)
  }
  let guide=''
  const a=anchors.get(activeKey),b=previewNode&&anchors.get(previewNode)
  if(a&&b&&a!==b){
    const oa=offsets.get(a.key),ob=offsets.get(b.key)
    const ax=a.right+(oa?.x??0),ay=a.middleY+(oa?.y??0),bx=(a.left===b.left?b.right:b.left)+(ob?.x??0),by=b.middleY+(ob?.y??0)
    const mid=a.left===b.left?Math.max(ax,bx)+32:(ax+bx)/2
    guide=`M ${ax} ${ay} C ${mid} ${ay} ${mid} ${by} ${bx} ${by}`
  }
  return <svg ref={svg} className="roadmap-connectors" aria-hidden="true">
    {Array.from(paths,([tone,d]) => <path key={tone} {...graphTone(tone)} d={d}/>)}
    {guide&&<path className="ar-guide" d={guide}/>}
  </svg>
}

type Navigation = {id:string; children:boolean; center?:boolean; paperId?:string}
function reveal(host:HTMLElement, camera:RoadmapViewport|null, {id,children,center,paperId}:Navigation) {
  const node = host.querySelector<HTMLElement>(`[data-concept="${CSS.escape(id)}"]`)
  if (!node || !host.clientWidth || !host.clientHeight) return
  const frame = host.getBoundingClientRect(), rect = node.getBoundingClientRect()
  const group = children && host.querySelector<HTMLElement>(`[data-paper-group="${CSS.escape(id)}"]`)
  const card = group && paperId && group.querySelector<HTMLElement>(`[data-reference-id="${CSS.escape(paperId)}"]`)
  const first = children && (card || host.querySelector<HTMLElement>(`[data-parent="${CSS.escape(id)}"]`))?.getBoundingClientRect()
  let {left,right,top,bottom} = rect
  if (first) {
    const familyLeft = Math.min(left,first.left), familyRight = Math.max(right,first.right)
    if (familyRight-familyLeft <= frame.width-24) {
      left = familyLeft
      right = familyRight
    } else if (card || !center) {
      left = first.left
      right = first.right
    }
  }
  if (first && Math.max(bottom,first.bottom)-Math.min(top,first.top) <= frame.height-74) {
    top = Math.min(top,first.top)
    bottom = Math.max(bottom,first.bottom)
  }
  if (center && node.dataset.parent) {
    const parent = host.querySelector<HTMLElement>(`[data-concept="${CSS.escape(node.dataset.parent)}"]`)?.getBoundingClientRect()
    if (parent && Math.max(right,parent.right)-Math.min(left,parent.left) <= frame.width-24 && Math.max(bottom,parent.bottom)-Math.min(top,parent.top) <= frame.height-74) {
      left = Math.min(left,parent.left)
      right = Math.max(right,parent.right)
      top = Math.min(top,parent.top)
      bottom = Math.max(bottom,parent.bottom)
    }
  }
  const dx = center ? frame.left+(frame.width-left-right)/2
    : left < frame.left+12 ? frame.left+12-left : Math.min(0,frame.right-12-right)
  let dy = center ? frame.top+(frame.height-48-top-bottom)/2
    : top < frame.top+12 ? frame.top+12-top : Math.min(0,frame.bottom-60-bottom)
  if (center && group && (card || group.parentElement?.classList.contains('roadmap-canvas'))) {
    const stack = group.getBoundingClientRect()
    dy = card && first ? frame.top+(frame.height-48-first.height)/2-first.top :
      frame.top+Math.max(18,(frame.height-48-stack.height)/2)-stack.top
  }
  camera?.panBy(dx,dy)
}

function PaperColumn({node,references,paperId,onSelect,tone,nodeProps}:Pick<Props,'references'|'paperId'|'onSelect'> & {node:SurveyNode; tone?:number; nodeProps:NodeLayout['nodeProps']}) {
  return <div role="group" aria-label={node.label+' 的关联文献'} data-paper-group={node.id}
    className="roadmap-paper-column" {...graphTone(tone)}>
    {node.papers.map(paper=>{
      const {number,title} = surveyPaperDetails(paper,references?.[paper.referenceId])
      const label = paper.methodLabel || title
      return <button type="button" key={paper.referenceId} className="roadmap-paper" title={label===title ? title : label+'\n'+title}
        aria-label={'查看文献依据：'+label} aria-description={label===title ? undefined : title}
        {...nodeProps(paperNodeKey(node.id,paper.referenceId))}
        data-parent={node.id} data-reference-id={paper.referenceId} data-origin={paper.origin}
        aria-current={paperId===paper.referenceId || undefined} onClick={()=>onSelect(node,paper.referenceId)}>
        <span className="roadmap-paper-icon"><FileText size={16} aria-hidden="true"/></span>
        <span className="roadmap-paper-content">
          <span className="roadmap-paper-meta">{paper.year && <b>{paper.year}</b>}{number!=null && <span>[{number}]</span>}<span>{paperOrigin(paper)}</span></span>
          <strong>{label}</strong>
        </span>
      </button>
    })}
  </div>
}

export default function CitationRoadmap({title,map,references,selectedId,paperId,onSelect,previewNode,names}:Props) {
  const {events,nodeProps,offsets,resetPositions} = useRoadmapNodes()
  const {byId,children} = useMemo(() => {
    const byId = new Map<string,SurveyNode>(), children = new Map<string|null,SurveyNode[]>()
    for (const node of map.nodes) {
      byId.set(node.id,node)
      const siblings = children.get(node.parentId)
      if (siblings) siblings.push(node)
      else children.set(node.parentId,[node])
    }
    return {byId,children}
  },[map.nodes])
  const roots = children.get(null) ?? []
  const documentTitle = map.title || title
  const rootLabel = map.rootLabel || documentTitle
  const [expanded,setExpanded] = useState<Set<string>>(() => new Set())
  const host = useRef<HTMLElement>(null)
  useLayoutEffect(()=>{
    if(!previewNode)return
    const el=host.current?.querySelector<HTMLElement>('[data-graph-node="'+CSS.escape(previewNode)+'"]')
    el?.classList.add('ar-linked');return ()=>el?.classList.remove('ar-linked')
  },[previewNode])
  const camera = useRef<RoadmapViewport>(null)
  const clicked = useRef<string|null>(null)
  const navigation = useRef<Navigation|null>(null)
  useLayoutEffect(() => {
    if (host.current && navigation.current) reveal(host.current,camera.current,navigation.current)
    navigation.current = null
  },[expanded])

  // A bookmark or outline selection can target a concept several levels down.
  useLayoutEffect(() => {
    const selected = selectedId ? byId.get(selectedId) : undefined
    if (!selected) {clicked.current = null; return}
    const manual = clicked.current === selected.id && !paperId
    const first = manual ? byId.get(selected.parentId ?? '') : selected
    const ancestors = new Set<string>()
    for (let current = first; current && !ancestors.has(current.id); current = byId.get(current.parentId ?? '')) {
      ancestors.add(current.id)
    }
    if (!manual) {
      clicked.current = null
      navigation.current = {id:selected.id,children:true,center:true,paperId}
    }
    // A worker refresh may replace the tree. Reveal any new ancestors while
    // respecting a disclosure the reader has explicitly closed.
    setExpanded(previous => manual && [...ancestors].every(id=>previous.has(id))
      ? previous : new Set([...previous,...ancestors]))
  },[selectedId,byId,paperId])

  useLayoutEffect(()=>{
    const frame = host.current
    if (!frame || !selectedId) return
    let visible = frame.clientWidth>0
    const observer = new ResizeObserver(()=>{
      const nextVisible = frame.clientWidth>0
      if (nextVisible && !visible) reveal(frame,camera.current,{id:selectedId,children:true,center:true,paperId})
      visible = nextVisible
    })
    observer.observe(frame)
    return ()=>observer.disconnect()
  },[selectedId,paperId])

  function select(node:SurveyNode, currentlyOpen:boolean|undefined) {
    clicked.current = node.id
    onSelect(node)
    if (currentlyOpen === undefined) return
    const open = !currentlyOpen
    navigation.current = {id:node.id,children:open}
    setExpanded(previous => {
      const next = new Set(previous)
      if (open) next.add(node.id)
      else next.delete(node.id)
      return next
    })
  }

  const selected = selectedId ? byId.get(selectedId) : undefined
  const paperLeaf = selected && expanded.has(selected.id) && !children.has(selected.id) && selected.papers.length ? selected : undefined
  let topBranch = paperLeaf
  while (topBranch?.parentId) topBranch = byId.get(topBranch.parentId)
  const paperTone = topBranch ? roots.indexOf(topBranch) : 0

  function branch(node:SurveyNode,tone:number,depth:number) {
    const next = children.get(node.id) ?? []
    const open = next.length ? expanded.has(node.id) : node.papers.length ? paperLeaf?.id === node.id : undefined
    const Disclosure = open ? ChevronDown : ChevronRight
    const description = [node.relation,originLabel(node)]
    if (next.length) description.push(next.length+' 个子概念')
    if (node.papers.length) description.push(node.papers.length+' 篇代表文献')
    return <li key={node.id} className="roadmap-branch" {...graphTone(tone)}>
      <button type="button" className="roadmap-node survey-graph-card" data-level="branch" data-depth={depth} {...nodeProps('concept:'+node.id)} data-concept={node.id} data-parent={node.parentId ?? ''}
        data-origin={node.origin} title={node.label} aria-label={node.label} aria-current={selectedId === node.id || undefined}
        aria-expanded={open} aria-description={description.filter(Boolean).join(' · ')}
        onClick={() => select(node,open)}>
        <strong>{names?.['concept:'+node.id]||node.label}</strong>
        {names?.['concept:'+node.id]&&<span className="ar-map-original">{node.label.split(/\.\s+[A-Z][a-z]+\s/)[0]}</span>}
        <span className="roadmap-meta" hidden={!!names?.['concept:'+node.id]}>
          {next.length > 0 && <span title={next.length+' 个子概念'}><GitFork size={11} aria-hidden="true"/>{next.length}</span>}
          {node.papers.length > 0 && <span title={node.papers.length+' 篇代表文献'}><BookOpen size={11} aria-hidden="true"/>{node.papers.length}</span>}
        </span>
        {open !== undefined && <Disclosure className="roadmap-disclosure" size={14} aria-hidden="true"/>}
      </button>
      {open && next.length > 0 && <ul className="roadmap-children" aria-label={node.label+' 的分支与文献'}>
        {next.map(child => branch(child,tone,depth+1))}
        {node.papers.length > 0 && <li><PaperColumn nodeProps={nodeProps} node={node}
          references={references} paperId={selectedId === node.id ? paperId : undefined} onSelect={onSelect}/></li>}
      </ul>}
    </li>
  }

  if (!roots.length) return <section className="knowledge-empty" aria-label="综述导图"><p role="status">当前可定位的原文还不足以构建概念分支。</p></section>
  return <div className="roadmap-frame">
    <section className="citation-roadmap survey-graph-surface survey-graph-theme" aria-label="综述导图" tabIndex={0} ref={host} {...events}>
      <div className="roadmap-canvas">
        <Connections offsets={offsets} expanded={expanded} map={map} selectedId={selectedId} previewNode={previewNode} activeKey={paperId&&selectedId?paperNodeKey(selectedId,paperId):selectedId?'concept:'+selectedId:'root'}/>
        <div className="roadmap-taxonomy">
        <button type="button" className="roadmap-title survey-graph-card" data-level="root" data-depth="0" {...nodeProps('root')} title={map.rootLabel || documentTitle} aria-label="导图概览" aria-description={rootLabel} onClick={() => onSelect(undefined)}>
          <span><BookOpen size={13} aria-hidden="true"/>综述主题</span>
          <strong>{names?.root||rootLabel}</strong>
        </button>
        <ul className="roadmap-children roadmap-roots" aria-label="研究分支">
          {roots.map((node,index) => branch(node,index,1))}
        </ul>
        </div>
        {paperLeaf && <PaperColumn nodeProps={nodeProps} node={paperLeaf} tone={paperTone} references={references} paperId={paperId} onSelect={onSelect}/>}
      </div>
    </section>
    <RoadmapTools resetPositions={resetPositions} hostRef={host} camera={camera}/>
  </div>
}
