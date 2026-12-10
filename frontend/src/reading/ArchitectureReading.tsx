import {useEffect, useMemo, useState} from 'react'
import {FileText} from 'lucide-react'
import {ApiError, sessionPost} from '../api'
import {indexSurveyBranches} from './researchEvolutionData'
import {graphTone} from './surveyGraphTone'
import type {SurveyEvidence, SurveyMap, SurveyNode} from './surveyMap'
import './architecture-reading.css'
import ArchitecturePanel,{type PanelActions,type PanelData} from './ArchitecturePanel'

type Props = {
  cache:Map<string,ReadingResponse>
  jobId:string
  map:SurveyMap
  title:string
  node?:SurveyNode
  paperId?:string
  onChapter?:(id:string)=>void
} & PanelActions
type Note =
  | {status:'loading'}
  | {status:'ready'; text:string; sources:SurveyEvidence[]}
  | {status:'unavailable'; reason?:string; retryable?:boolean; sources?:SurveyEvidence[]}
export type ReadingResponse = Exclude<Note,{status:'loading'}> & {canExplain?:boolean;generating?:boolean;panel?:PanelData;details?:{text:string;sources:SurveyEvidence[]}[]}
const loading={status:'loading'} as const
const sourceNames={figure:'图',table:'表',text:'原文'}
const unavailableReasons:Record<string,string>={
  'no-evidence':'现有原文不足以形成可靠的架构解读。',
  'unverified':'现有原文不足以支持可靠的架构解读。',
  'model-unavailable':'当前服务尚未配置架构解读。',
  'invalid-scope':'当前选区已更新，暂时无法读取解读。',
  'map-not-ready':'综述导图就绪后即可读取架构解读。',
}

function useReadingNote(cache:Map<string,ReadingResponse>,jobId:string,map:SurveyMap,nodeId?:string,paperId?:string) {
  const params=new URLSearchParams()
  if (nodeId) params.set('concept',nodeId)
  if (paperId) params.set('paper',paperId)
  const path='/api/jobs/'+encodeURIComponent(jobId)+'/architecture-reading'+(params.size ? '?'+params : '')
  const version=map.mapVersion ?? map
  const [attempt,setAttempt]=useState(0)
  const [answer,setAnswer]=useState<{path:string;version:typeof version;attempt:number;note:ReadingResponse|typeof loading}>()
  useEffect(()=>{
    const controller=new AbortController()
    const key=map.mapVersion && map.mapVersion+':'+path
    const cached=key && cache.get(key)
    if (!attempt && cached) {
      setAnswer({path,version,attempt,note:cached})
      return
    }
    async function read() {
      let note:ReadingResponse
      try {
        let reply=await sessionPost<ReadingResponse>(path,{},controller.signal)
        if(reply.canExplain&&!controller.signal.aborted){
          const initial=reply
          setAnswer({path,version,attempt,note:{...initial,generating:true}})
          await new Promise(resolve=>setTimeout(resolve,650))
          if(controller.signal.aborted)return
          try{reply=await sessionPost<ReadingResponse>(path+(params.size?'&':'?')+'explain=true',{},controller.signal)}
          catch{reply=initial.status==='ready'?initial:{...initial,retryable:true}}
        }
        if (reply.status==='ready' && typeof reply.text==='string' && /\p{Script=Han}/u.test(reply.text) &&
          reply.sources?.length && reply.sources.every(s=>s.page>0 && s.text?.trim())) {
          note=reply
        } else {
          note=reply.status==='unavailable' ? reply : {status:'unavailable',reason:'unverified'}
        }
      } catch (error) {
        note={status:'unavailable',retryable:!(error instanceof ApiError) || error.status>=500}
      }
      if (controller.signal.aborted) return
      if (key && note.status==='ready' && !note.canExplain) {
        if (cache.size>=24) cache.delete(cache.keys().next().value!)
        cache.set(key,note)
      }
      setAnswer({path,version,attempt,note})
    }
    const timer=setTimeout(()=>void read(),120)
    return ()=>{clearTimeout(timer);controller.abort()}
  },[cache,path,version,attempt,map.mapVersion])
  const note=answer?.path===path && answer.version===version && answer.attempt===attempt ? answer.note : loading
  return {note,retry:()=>setAttempt(n=>n+1)}
}

export default function ArchitectureReading({cache,jobId,map,title,node,paperId,onChapter,...actions}:Props) {
  const {note,retry}=useReadingNote(cache,jobId,map,node?.id,paperId)
  const chapter=node && !paperId && note.status!=='loading' ? note.panel?.chapterId : undefined
  useEffect(()=>{if(chapter)onChapter?.(chapter)},[chapter,onChapter])
  const index=useMemo(()=>indexSurveyBranches(map),[map])
  const root=node && index.paths.get(node.id)?.[0]
  const message=note.status==='unavailable' && unavailableReasons[note.reason ?? '']
  const sources=note.status!=='loading' && Array.isArray(note.sources) ? note.sources.filter(s=>s?.page>0 && s.text?.trim()) : []
  const evidence=sources.length>0 && <section className="architecture-sources" aria-label="原文依据">
      <h3>原文依据</h3>
      {sources.map((source,i)=><figure key={i}>
        <blockquote>{source.text}</blockquote>
        <figcaption><button type="button" aria-label={'定位第 '+source.page+' 页原文'} onClick={()=>actions.onLocate(source)}>
          <FileText size={13} aria-hidden="true"/>{sourceNames[source.kind] || '原文'} · 第 {source.page} 页
        </button></figcaption>
      </figure>)}
    </section>
  return <article className="architecture-reading survey-graph-theme" aria-label="架构解读" {...graphTone(root ? index.roots.indexOf(root) : undefined)}>
    {note.status!=='loading' && 'panel' in note && note.panel ? <ArchitecturePanel key={[jobId,map.mapVersion,node?.id,paperId].join(':')}
      jobId={jobId} data={note.panel} selectedId={paperId?undefined:node?.id} text={note.status==='ready'?note.text:undefined}
      details={note.details} generating={note.generating} actions={actions}>{sources.length>0&&<details className="ar-more"><summary>原文依据 · {sources.length}<span aria-hidden="true">⌄</span></summary>{evidence}
        <small className="ar-provenance">{note.panel.sourceMode==='reviewed'?'本版导读沿用已审阅的讲解。教学举例用于帮助理解。':note.panel.sourceMode==='local'?'中文导读由本机模型根据本节点原文生成。':'可点击页码回到本文核对。'}</small></details>}
      {note.generating?<small role="status">正在对照导图与论文原文…</small>:(note.canExplain||note.status==='unavailable'&&note.retryable)&&<button className="ar-page" onClick={retry}>{note.status==='ready'?'补充解读':'生成中文解读'}</button>}
    </ArchitecturePanel>:<>
      <h2 className="architecture-title">{title}</h2>
      {note.status==='ready' ? <p className="architecture-note">{note.text}</p> :
        <div className="architecture-status" role="status"><p>{note.status==='loading'?'正在读取架构解读…':message||'暂时无法读取这段架构解读。'}</p>
          {note.status==='unavailable'&&note.retryable&&<button onClick={retry}>重新读取</button>}
        </div>}{evidence}</>}
  </article>
}
