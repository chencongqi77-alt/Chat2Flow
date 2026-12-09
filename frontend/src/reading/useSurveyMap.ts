import {useEffect, useRef, useState} from 'react'
import {getJson, sessionPost} from '../api'
import type {SurveyMap} from './surveyMap'

export function useSurveyMap(jobId:string, active:boolean) {
  const [map, setMap] = useState<SurveyMap>()
  const [error, setError] = useState('')
  const verified = useRef<{jobId:string;until:number}>(undefined)
  const reload = useRef<(restart?:boolean)=>void>(()=>{})
  useEffect(() => {
    if (!active) return
    const path = '/api/jobs/' + encodeURIComponent(jobId) + '/survey-map'
    let timer:ReturnType<typeof setTimeout>
    let request:AbortController|undefined
    async function read(restart = false) {
      clearTimeout(timer)
      request?.abort()
      request = new AbortController()
      const {signal} = request
      verified.current=undefined
      setError('')
      if (restart) setMap(undefined)
      try {
        const body = restart
          ? await sessionPost<SurveyMap>(path, {}, signal)
          : await getJson<SurveyMap>(path, signal)
        if (signal.aborted) return
        setMap(body)
        if (body.status==='ready' && body.mapVersion) verified.current={jobId,until:Date.now()+30_000}
        if (body.status === 'building') timer = setTimeout(read, 2500)
      } catch (reason) {
        if (!signal.aborted) setError(reason instanceof Error ? reason.message : '读取导图失败，请重试。')
      }
    }
    reload.current = restart => {void read(restart)}
    if (verified.current?.jobId!==jobId || verified.current.until<=Date.now()) reload.current()
    return () => {
      clearTimeout(timer)
      request?.abort()
      reload.current = ()=>{}
    }
  }, [jobId, active])
  return {map, error, reread:()=>reload.current(), retry:()=>reload.current(true)}
}
