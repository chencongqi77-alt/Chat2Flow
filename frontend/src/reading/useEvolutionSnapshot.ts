import {useEffect, useRef, useState, useEffectEvent} from 'react'
import {getJson, sessionPost} from '../api'
import type {SurveyEvidence} from './surveyMap'

type Passage = {quote:string; source?:SurveyEvidence; url?:string}
export type MilestoneNote = Passage & {headline:string; text:string; context?:Passage}
export type EvolutionProgress = {total:number; processed:number; explained:number; sourceOnly:number}
export type EvolutionNotes = Record<string,MilestoneNote>
type Base = {mapVersion?:string; progress?:EvolutionProgress; message?:string}
type Snapshot = Base & (
  | {status:'building'}
  | {status:'failed'}
  | {status:'ready'; notes:EvolutionNotes; sourceOnly:Record<string,string>}
)
type Response = Snapshot | (Base & {status:'loading'}) | (Base & {status:'disconnected';message:string})
const pending:Response={status:'loading'}

function isComplete(snapshot:Extract<Snapshot,{status:'ready'}>) {
  const {notes,sourceOnly,progress}=snapshot
  if (!notes || typeof notes!=='object' || !progress) return false
  const explained=Object.keys(notes), sources=Object.keys(sourceOnly ?? {})
  if (progress.processed!==progress.total || progress.explained!==explained.length ||
    progress.sourceOnly!==sources.length || explained.length+sources.length!==progress.total) return false
  if (sources.some(id=>typeof sourceOnly[id]!=='string' || !sourceOnly[id].trim())) return false
  return explained.every(id=>{
    const note=notes[id]
    return !Object.hasOwn(sourceOnly ?? {},id) && note && typeof note.headline==='string' &&
      /\p{Script=Han}/u.test(note.headline) && typeof note.text==='string' && /\p{Script=Han}/u.test(note.text) &&
      typeof note.quote==='string' && !!note.quote.trim() && !!(note.source?.page || /^https?:\/\//i.test(note.url ?? ''))
  })
}

export function useEvolutionSnapshot(jobId:string,visible:boolean,mapVersion?:string) {
  const [result,setResult]=useState<{jobId:string;mapVersion?:string;response:Response}>()
  const reload=useRef<(restart:boolean)=>void>(()=>{})
  const reusable=useEffectEvent(()=>Boolean(mapVersion && result?.jobId===jobId && result.mapVersion===mapVersion &&
    result.response.status==='ready' && result.response.mapVersion===mapVersion))
  useEffect(()=>{
    if (!visible) return
    const path='/api/jobs/'+encodeURIComponent(jobId)+'/evolution-notes'
    const controller=new AbortController()
    let timer:ReturnType<typeof setTimeout>|undefined
    let active=false
    function show(response:Response) {
      if (!controller.signal.aborted) setResult({jobId,mapVersion,response})
    }
    async function read(restart=false) {
      if (active || controller.signal.aborted) return
      active=true
      try {
        const response=restart
          ? await sessionPost<Snapshot>(path,{},controller.signal)
          : await getJson<Snapshot>(path,controller.signal)
        if (controller.signal.aborted) return
        if (response.status==='ready' && !isComplete(response)) {
          show({status:'disconnected',message:'整篇综述的结果尚未通过完整性核验，请重新读取。'})
        } else if (response.status==='ready' || response.status==='failed' || response.status==='building') {
          show(response)
          if (response.status==='building') timer=setTimeout(()=>void read(),2000)
        } else {
          show({status:'disconnected',message:'研究演进状态无法识别，请重新读取。'})
        }
      } catch(error) {
        show({status:'disconnected',message:error instanceof Error ? error.message : '暂时无法读取研究演进。'})
      } finally {active=false}
    }
    reload.current=restart=>{
      if (active) return
      clearTimeout(timer)
      show(pending)
      void read(restart)
    }
    if (!reusable()) void read()
    return ()=>{clearTimeout(timer);controller.abort();reload.current=()=>{}}
  },[jobId,mapVersion,visible])
  return {
    snapshot:(result?.jobId===jobId && result.mapVersion===mapVersion ? result.response : pending),
    reread:()=>reload.current(false),
    retry:()=>reload.current(true),
  }
}
