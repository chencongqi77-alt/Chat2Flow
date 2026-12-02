import {useEffect, useMemo, useRef, useState} from 'react'
import {Background, BaseEdge, Controls, Handle, MarkerType, Position, ReactFlow, type Edge, type EdgeProps, type Node, type NodeProps} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import './references.css'
import {useApi} from '../useApi'
import {responseJson} from '../api'
import {nodeDragThreshold, useDraggableNodes} from '../graphInteractions'
import ReferenceLinks from '../reading/ReferenceLinks'

type Group = {id:string; label:string; count:number}
type Summary = {title:string; total:number; sourceCount?:number; reportedCount?:number; status:string; provenance?:string; groups:Group[]; citedByCount?:number; documentVersion?:string; paperId?:string; jobId?:string}
type Evidence = {section:string; page:number; blockIndex?:number; text:string}
type Reference = {ordinal:number; title:string; entry:string; url?:string; targetId:string; catalogId?:string; evidence:Evidence[]; groupLabel:string}
type Result = {items:Reference[]; total:number; nextCursor:number|null}
type Point = Node<{label:string; caption:string},'reference'>
const nodeTypes = {reference: function ReferenceNode({data}: NodeProps<Point>) {
  return <div className="ref-node"><Handle type="target" position={Position.Top} /><small>{data.caption}</small>
    <strong title={data.label}>{data.label}</strong><Handle type="source" position={Position.Bottom} /></div>
}}

async function readBibliography<T>(url:string, signal?:AbortSignal):Promise<T> {
  const response = await fetch(url, {signal})
  if (response.status === 404) throw new Error('找不到对应的馆藏或任务')
  if (response.status === 409) throw new Error('书目版本已更新，请重新读取分组')
  return responseJson<T>(response, '读取书目失败，请重试')
}

function CitingSurveys({id,count}:{id:string;count:number}) {
  const [open,setOpen]=useState(false)
  const [cursors,setCursors]=useState([''])
  const response=useApi<{items:{id:string;title:string;year:number}[]; nextCursor:string}>(
    open ? '/api/references/cited-by?'+new URLSearchParams({surveyId:id,after:cursors.at(-1) || ''}) : null,0,readBibliography)
  return <details className="ref-incoming" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>Cited By · 引用本文的馆藏综述（{count}）</summary>
    <p>来自已入库的参考文献。</p>
    {response.data ? <><ul>{response.data.items.map(p=><li key={p.id}><a href={'/?'+new URLSearchParams({q:p.id,references:p.id})}>
      {p.title}</a> · {p.year}</li>)}</ul>
      { (cursors.length>1 || response.data.nextCursor) && <nav aria-label="被引翻页">
        <button disabled={cursors.length===1} onClick={()=>setCursors(c=>c.slice(0,-1))}>上一页</button>
        <button disabled={!response.data.nextCursor} onClick={()=>setCursors([...cursors,response.data!.nextCursor])}>下一页</button></nav>}
    </> : response.error ? <button onClick={response.retry}>重新读取被引记录</button> : <p>正在读取…</p>}
  </details>
}

function BranchEdge({id,sourceX,sourceY,targetX,targetY,markerEnd}:EdgeProps) {
  const rail=sourceY+12
  const gutter=targetX-90
  return <BaseEdge id={id} markerEnd={markerEnd}
    path={`M ${sourceX} ${sourceY} V ${rail} H ${gutter} V ${targetY-9} H ${targetX} V ${targetY}`}/>
}
const edgeTypes = {branch:BranchEdge}

function diagram(title:string, groups:Group[], current:Group|undefined, entries:Reference[], listing:boolean) {
  const nodes:Point[] = [], edges:Edge[] = []
  const add = (id:string,label:string,caption:string,x:number,y:number,parent?:string) => {
    nodes.push({id,type:'reference',data:{label,caption},position:{x,y},width:164,height:54,
      ariaLabel:caption+' '+label, className: id === 'source' ? 'ref-source' : id.startsWith('g:') ? 'ref-group' : 'ref-work'})
    if (parent) edges.push({id:parent+'|'+id,source:parent,target:id,type:id==='selected' ? 'straight' : 'branch',
      markerEnd:{type:MarkerType.ArrowClosed,width:10,height:10}})
  }
  const count = listing ? entries.length : groups.length
  const columns = Math.max(1,Math.min(4,count))
  const centerX = (columns-1)*94
  add('source',title,'中心综述',centerX,0)
  if (current) add('selected',current.label,current.count+' 篇引用',centerX,78,'source')
  for (let i=0;i<count;i++) {
    const x=(i%columns)*188, y=(current ? 166 : 94)+Math.floor(i/columns)*79
    if (listing) add('r:'+entries[i].ordinal,entries[i].title,'References · '+entries[i].ordinal,x,y,current ? 'selected' : 'source')
    else add('g:'+groups[i].id,groups[i].label,groups[i].count+' 篇 · 展开',x,y,'source')
  }
  return {nodes,edges}
}

type Props = {jobId?:string; paperId?:string; onLocate:(physicalPage:number,blockIndex?:number,jobId?:string,text?:string,section?:string)=>void;
  onInspect?:(title:string,text:string,page?:number,blockIndex?:number)=>void}
export default function ReferencesPanel(props:Props) {
  return <ReferenceExplorer key={props.jobId || props.paperId} {...props}/>
}

function ReferenceExplorer({jobId,paperId,onLocate,onInspect}:Props) {
  const [revision,retry] = useState(0)
  const [mode,setMode] = useState<'groups'|'list'>('groups')
  const [group,setGroup] = useState('')
  const [draft,setDraft] = useState(''), [query,setQuery] = useState('')
  const [cursors,setCursors] = useState([0]), [groupPage,setGroupPage] = useState(0)
  const [budget,setBudget] = useState(24)
  const [picked,setPicked] = useState<Reference|null>(null)
  const detail = useRef<HTMLElement>(null)
  function inspect(item:Reference) {
    setPicked(item)
    const first=item.evidence[0]
    onInspect?.(item.title,first?.text || item.entry,first?.page,first?.blockIndex)
  }
  useEffect(()=>{
    if (picked && !onInspect) detail.current?.scrollIntoView({block:'nearest'})
  },[picked,onInspect])
  const source = new URLSearchParams(jobId ? {jobId} : {surveyId:paperId || ''}).toString()
  const overview = useApi<Summary>('/api/references/groups?'+source,revision,readBibliography)
  const data = overview.data
  const limit = Math.min(budget-2,12)
  const listing = mode === 'list' || Boolean(group)
  const search = new URLSearchParams({after:String(cursors[cursors.length-1]),limit:String(limit),q:query})
  if (group) search.set('group',group)
  if (data?.documentVersion) search.set('version',data.documentVersion)
  const result = useApi<Result>(listing && data?.total ? '/api/references?'+source+'&'+search : null,revision,readBibliography)
  const current = data?.groups.find(g=>g.id===group)
  const groupSize = budget-1
  const visible = useMemo(()=> data?.groups.slice(groupPage*groupSize,(groupPage+1)*groupSize) || [],[data,groupPage,groupSize])
  const layout = useMemo(()=>diagram(data?.title || '',visible,current,result.data?.items || [],listing),
    [data?.title,visible,current,result.data,listing])
  const {nodes,onNodesChange} = useDraggableNodes(layout.nodes)
  function choose(value:string,all=false) {
    setGroup(value);setMode(all ? 'list' : 'groups');setCursors([0]);setPicked(null);setDraft('');setQuery('')
  }
  const err = overview?.error || result?.error
  if (err) return <section className="refs-panel"><p role="alert">{err}</p><button onClick={()=>{choose('');retry(v=>v+1)}}>重新读取</button></section>
  if (!data) return <section className="refs-panel" role="status">正在读取书目分组…</section>
  return <section className="refs-panel" aria-label="引用图谱">
    <header><div><small>References · 该综述引用</small><h2>引用图谱</h2></div>
      <span>{data.provenance || '馆藏书目'}{data.total > 0 && ' · '+data.total+' 项'}</span></header>
    {!data.total ? <p role="status">{data.status === 'missing' ? '尚无此文献的书目缓存，可在精读完成后查看原文提取的引用。' :
        '当前来源没有可展示的参考文献。'}</p> : <>
      {data.status === 'partial' && <p>来源声明 {data.reportedCount} 条，已取得 {data.sourceCount} 条书目。</p>}
      <div className="ref-actions"><button aria-pressed={mode==='groups'&&!group} onClick={()=>choose('')}>分组总览</button>
        <button aria-pressed={mode==='list'&&!group} onClick={()=>choose('',true)}>全部书目</button>
        <label>节点预算 <select value={budget} onChange={e=>{setBudget(Number(e.target.value));setGroupPage(0);setCursors([0]);setPicked(null)}}>
          {[20,24,40,50].map(x=><option key={x}>{x}</option>)}</select></label></div>
      <div className="ref-graph" data-visible-nodes={nodes.length}>
        <ReactFlow<Point> key={[mode,group,groupPage,budget,cursors.at(-1),query,nodes.length].join('|')}
          nodes={nodes} edges={layout.edges} onNodesChange={onNodesChange} nodeDragThreshold={nodeDragThreshold} nodeTypes={nodeTypes} edgeTypes={edgeTypes} nodesConnectable={false}
          deleteKeyCode={null} fitView fitViewOptions={{padding:.12,maxZoom:1}} minZoom={.2} zoomOnScroll={false}
          onNodeClick={(_,node)=>{ if(node.id.startsWith('g:')) choose(node.id.slice(2))
            else if(node.id.startsWith('r:')) {
              const item=result.data?.items.find(r=>r.ordinal===Number(node.id.slice(2)))
              if (item) inspect(item)
            } }}>
          <Controls showInteractive={false} orientation="horizontal"/><Background gap={20} size={1} color="#dadada" /></ReactFlow></div>
      {!listing ? <>
        <div className="ref-group-list">{visible.map(g=><button key={g.id} onClick={()=>choose(g.id)}>{g.label} <b>{g.count}</b></button>)}</div>
        {data.groups.length>groupSize && <nav aria-label="分组翻页"><button disabled={!groupPage} onClick={()=>setGroupPage(x=>x-1)}>上一组页</button>
          <button disabled={(groupPage+1)*groupSize>=data.groups.length} onClick={()=>setGroupPage(x=>x+1)}>下一组页</button></nav>}
      </> : <>
        <h3>{current?.label || '全部参考文献'}</h3>
        <form className="ref-actions" onSubmit={e=>{e.preventDefault();setQuery(draft.trim());setCursors([0]);setPicked(null)}}>
          <input type="search" aria-label="检索书目" placeholder="检索题名、标识或原始书目" maxLength={240} value={draft} onChange={e=>setDraft(e.target.value)}/>
          <button>检索书目</button></form>
        {!result.data ? <p role="status">正在读取这一页…</p> : !result.data?.total ? <p role="status">没有符合条件的书目。</p> :
          <><ol className="ref-results">{result.data.items.map(r=><li key={r.ordinal}>
            <button onClick={()=>inspect(r)}><span>{r.ordinal}</span>{r.title}</button></li>)}</ol>
          <nav aria-label="引用翻页"><button disabled={cursors.length===1} onClick={()=>{setPicked(null);setCursors(v=>v.slice(0,-1))}}>上一页</button>
            <span>第 {cursors.length} 页 · 共 {result.data.total} 项</span>
            <button disabled={!result.data.nextCursor} onClick={()=>{setPicked(null);setCursors([...cursors,result.data!.nextCursor!])}}>下一页</button></nav></>}
      </>}
      {picked && <aside ref={detail} aria-label="引用详情"><h3>书目与证据</h3><p>{picked.entry}</p>
        <div className="ref-actions">
          {picked.catalogId && <a href={'/?'+new URLSearchParams({surveyId:picked.catalogId})}>馆藏详情</a>}
          <ReferenceLinks reference={picked}/>
        </div>
        {picked.evidence.length ? picked.evidence.map((e,i)=><blockquote key={i}><p>{e.text}</p>
          {(jobId || data.jobId) && <button onClick={()=>onLocate(e.page,e.blockIndex,jobId || data.jobId,e.text,e.section)}>定位原文第 {e.page} 页</button>}
          </blockquote>) : <p>此来源未提供可定位的引句。</p>}
      </aside>}
    </>}
    {!!data.citedByCount && (data.paperId || paperId) && <CitingSurveys count={data.citedByCount} id={(data.paperId || paperId)!}/>}
  </section>
}
