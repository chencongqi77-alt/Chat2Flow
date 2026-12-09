import {useEffect, useMemo, useState, useEffectEvent} from 'react'
import {getJson} from '../api'
import type {ReferenceSource} from './reference'
import {surveyPaperDetails, type SurveyEvidence, type SurveyMap, type SurveyNode, type SurveyPaper} from './surveyMap'

export type EvolutionWork = ReferenceSource & {
  id:string; year:number; sectionId:string; sectionIds:string[]
  page:number|null; blockIndex:number|null; quote:string|null; quoteKind?:SurveyEvidence['kind']
}
export type UndatedEvolutionWork = Omit<EvolutionWork,'year'> & {year:null}
export type Evolution = {undatedWorks?:UndatedEvolutionWork[]; works:EvolutionWork[]; undatedCount:number; resourceCount:number; undatedIds?:string[]; resourceIds?:string[]}

export function indexSurveyBranches(map?:SurveyMap) {
  const nodes = map?.nodes ?? []
  const candidates = new Map(nodes.map(node => [node.id,node]))
  const byId = new Map<string,SurveyNode>()
  const owners = new Map<string,SurveyNode[]>()
  const assignments = new Map<string,SurveyPaper[]>()
  const paths = new Map<string,SurveyNode[]>()
  for (const node of nodes) {
    const path:SurveyNode[] = []
    const visited = new Set<string>()
    let ancestor:SurveyNode|undefined = node
    while (ancestor && !visited.has(ancestor.id)) {
      visited.add(ancestor.id)
      path.push(ancestor)
      ancestor = candidates.get(ancestor.parentId ?? '')
    }
    if (path.at(-1)?.parentId!==null) continue
    byId.set(node.id,node)
    paths.set(node.id,path.reverse())
    for (const paper of node.papers) {
      const papers = assignments.get(paper.referenceId)
      if (papers) papers.push(paper)
      else assignments.set(paper.referenceId,[paper])
      const list = owners.get(paper.referenceId)
      if (list) list.push(node)
      else owners.set(paper.referenceId,[node])
    }
  }
  return {byId, paths, owners, assignments, roots:nodes.filter(node => node.parentId===null)}
}

// The bibliography supplies metadata for assigned papers. Figure-only examples get their
// year from the map when every assignment that supplies a date agrees on it.
export function mappedEvolution(data:Evolution, map?:SurveyMap):Evolution {
  const index=indexSurveyBranches(map?.status==='ready' ? map : undefined)
  const bibliography=new Map(data.works.map(w=>[w.id,w]))
  const undatedBibliography=new Map(data.undatedWorks?.map(w=>[w.id,w]))
  const resources=new Set(data.resourceIds)
  const works:EvolutionWork[]=[], undatedWorks:UndatedEvolutionWork[]=[], resourceIds:string[]=[]
  for (const [id,assignments] of index.assignments) {
    if (resources.has(id)) {resourceIds.push(id); continue}
    const dated=bibliography.get(id)
    if (dated) {works.push(dated); continue}
    const paper=assignments[0], source=paper.evidence
    const years=new Set(assignments.map(p=>p.year).filter((y):y is number=>
      typeof y==='number' && Number.isInteger(y) && y>=1000 && y<=2999))
    const stored=undatedBibliography.get(id)
    const details=stored ?? {id,title:surveyPaperDetails(paper).title,number:Number(paper.number) || null,
      sectionId:source.sectionId,sectionIds:[source.sectionId],page:source.page,blockIndex:source.blockIndex,
      quote:source.text,quoteKind:source.kind,url:paper.findings?.find(f=>f.url)?.url}
    if (years.size===1) works.push({...details,year:[...years][0]})
    else undatedWorks.push({...details,year:null})
  }
  return {works,undatedWorks,undatedIds:undatedWorks.map(w=>w.id),undatedCount:undatedWorks.length,
    resourceIds,resourceCount:resourceIds.length}
}

export function useResearchEvolution(jobId:string, active:boolean, map?:SurveyMap) {
  const mapVersion=map?.mapVersion
  const [result,setResult] = useState<{jobId:string;mapVersion?:string;attempt:number;data:Evolution}>()
  const [error,setError] = useState('')
  const [attempt,setAttempt] = useState(0)
  const isCurrent=useEffectEvent(()=>Boolean(mapVersion && result?.jobId===jobId && result.mapVersion===mapVersion && result.attempt===attempt))
  useEffect(() => {
    if (!active || isCurrent()) return
    const abort = new AbortController()
    setError('')
    getJson<Evolution>('/api/jobs/'+encodeURIComponent(jobId)+'/research-evolution?classify=false',abort.signal)
      .then(data => {if (!abort.signal.aborted) setResult({jobId,mapVersion,data,attempt})})
      .catch(cause => {if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : '无法读取研究演进')})
    return () => abort.abort()
  },[jobId,active,attempt,mapVersion])
  const data=result?.mapVersion===mapVersion ? result?.data : undefined
  const combined = useMemo(()=>data && mappedEvolution(data,map),[data,map])
  return {data:combined,error,retry:()=>setAttempt(n => n+1)}
}
