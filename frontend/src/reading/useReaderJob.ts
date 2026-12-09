import {useEffect, useState} from 'react'
import {ApiError, checkSessionResponse, fetchWithSession, getJson, sessionPost} from '../api'
import {platformUser} from '../account/session'
import {pageTitle} from '../brand'
import type {Job} from './types'

export const accountUrl = '/?account=1'
const jobPath = (id:string) => '/api/jobs/'+encodeURIComponent(id)
const pending = (status?:string) => status === 'queued' || status === 'running'
type Request = {url:URL; initial?:Job; record:boolean; retain?:boolean}
type Read = {request:Request; job?:Job; empty?:boolean; error?:string}

export function jobId(url:URL) {
  return url.pathname.match(/^\/reader\/([^/]+)\/?$/)?.[1] || url.searchParams.get('job')
}
function selection(url:URL) {
  const topic = url.searchParams.get('topic'), paper = url.searchParams.get('paper')
  return topic && paper ? {topic,paper} : history.state?.atlasSelection
}
export function homeLink(url:URL) {
  const from = url.searchParams.get('from')
  if (from) {
    try {
      const back = new URL(from,location.origin)
      if (back.origin === location.origin && ['/', '/account','/explore'].includes(back.pathname)) return back.href
    } catch { /* Ignore malformed legacy return URLs. */ }
  }
  const previous = selection(url)
  return previous ? '/?'+new URLSearchParams(previous) : '/'
}

export function useReaderJob() {
  const [request,load] = useState<Request>(()=>({url:new URL(location.href),record:true}))
  const [result,setResult] = useState<Read>()
  // A transient status failure or a retry must not discard the open PDF and unsent chat.
  const retained = request.retain && result?.job?.id===jobId(request.url) ? result.job : undefined
  const read = result?.request===request ? result : retained ? {request,job:retained} : undefined
  useEffect(()=>{
    const pop = () => load({url:new URL(location.href),record:true})
    window.addEventListener('popstate',pop)
    return () => window.removeEventListener('popstate',pop)
  },[])
  useEffect(()=>{
    let timer:ReturnType<typeof setTimeout>
    const controller = new AbortController()
    const {signal} = controller
    function publish(data:Omit<Read,'request'>) {
      if (!signal.aborted) setResult({request,...data})
    }
    async function show(job:Job, record:boolean) {
      if (signal.aborted) return
      const url = new URL(location.href)
      if (!jobId(url) || jobId(url)!==job.id) {
        const previous = selection(url)
        if (!url.searchParams.has('surveyId')) {
          url.searchParams.delete('paper')
          url.searchParams.delete('topic')
        }
        if (/^\/reader\/[^/]+\/?$/.test(url.pathname)) url.pathname='/reader/'+encodeURIComponent(job.id)
        else url.searchParams.set('job',job.id)
        history.replaceState({atlasSelection:previous},'',url)
        window.dispatchEvent(new Event('kesearch:navigation'))
      }
      document.title = pageTitle(job.title || job.filename || '综述精读')
      publish({job})
      if (record) void fetchWithSession(jobPath(job.id)+'/reading-history',
        {method:'POST',signal,keepalive:true},platformUser()).then(checkSessionResponse).catch(()=>{})
      const deadline = job.link_check?.next_check_at
      const delay = pending(job.status) || pending(job.link_check?.status) ? 1800 :
        deadline && Number.isFinite(deadline) && deadline>0 ? Math.min(2147483647,Math.max(1800,deadline*1000-Date.now())) : 0
      if (delay) timer = setTimeout(async ()=>{
        try { await show(await getJson<Job>(jobPath(job.id),signal),false) }
        catch(error) {publish({job,error:message(error)})}
      },delay)
    }
    async function open() {
      const url = request.url
      const id = jobId(url), survey = url.searchParams.get('surveyId')
      if (url.pathname==='/' || url.searchParams.get('view')==='text') {
        const canonical = new URL(location.href)
        if (url.pathname==='/') canonical.pathname='/reader.html'
        if (canonical.searchParams.get('view')==='text') canonical.searchParams.delete('view')
        history.replaceState(history.state,'',canonical)
        window.dispatchEvent(new Event('kesearch:navigation'))
      }
      if (request.initial) return show(request.initial,request.record)
      if (id) {
        try { return await show(await getJson<Job>(jobPath(id),signal),request.record) }
        catch (error) {
          if (!survey || !(error instanceof ApiError) || error.status!==404) throw error
        }
      }
      const paper = survey || url.searchParams.get('paper')
      if (paper) return show(await sessionPost<Job>('/api/papers/read',{paper_id:paper},signal,platformUser()),request.record)
      if (url.searchParams.get('upload')!=='1') {
        const {jobs} = await getJson<{jobs:Job[]}>('/api/jobs',signal)
        if (jobs.length) return show(jobs[0],false)
      }
      document.title = pageTitle('综述精读')
      publish({empty:true})
    }
    void open().catch(error=>{
      if (signal.aborted) return
      setResult(previous=>({request,error:message(error),
        job:request.retain && previous?.job?.id===jobId(request.url) ? previous.job : undefined}))
    })
    return () => {controller.abort();clearTimeout(timer)}
  },[request])
  function switchJob(id:string,initial?:Job) {
    const url = new URL(location.href)
    if (id!==jobId(url)) {
      if (url.searchParams.get('from')!==accountUrl) url.searchParams.delete('from')
      for (const key of ['job','surveyId','topicId','upload','paper','topic','section','chapter','concept','figure','method','page','tab','view','focus','notes','block']) url.searchParams.delete(key)
      if (/^\/reader\/[^/]+\/?$/.test(url.pathname)) url.pathname='/reader/'+encodeURIComponent(id)
      else url.searchParams.set('job',id)
      history.pushState(null,'',url)
      window.dispatchEvent(new Event('kesearch:navigation'))
    }
    load({url,initial,record:true,retain:true})
  }
  return {read,switchJob,request,reload:()=>load({url:new URL(location.href),record:false,retain:true}),
    resume:(job:Job)=>load({url:new URL(location.href),initial:job,record:false,retain:true})}
}
export function message(error:unknown) {
  return error instanceof ApiError ? error.detail : error instanceof Error ? error.message : '无法连接工作台，请检查本地服务后重试。'
}
