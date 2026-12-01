import {useEffect, useRef, useState} from 'react'
import {getJson, sessionPost} from '../api'
import type {SurveyMap} from './surveyMap'

export function useSurveyMap(jobId:string, active:boolean) {
  const [map, setMap] = useState<SurveyMap>()
  const [error, setError] = useState('')
  const reload = useRef<()=>void>(()=>{})
  useEffect(() => {
    if (!active) return
    const path = '/api/jobs/' + encodeURIComponent(jobId) + '/survey-map'
    let timer:ReturnType<typeof setTimeout>
    let request:AbortController
    async function read(start:boolean) {
      clearTimeout(timer)
      request?.abort()
      request = new AbortController()
      const {signal} = request
      setError('')
      try {
        const body = start
          ? await sessionPost<SurveyMap>(path, {}, signal)
          : await getJson<SurveyMap>(path, signal)
        if (signal.aborted) return
        setMap(previous => previous?.status === 'building' && body.status === 'building' &&
          previous.stage === body.stage ? previous : body)
        if (body.status === 'building') timer = setTimeout(() => read(false), 2500)
        else if (!start && body.status === 'ready' && body.canRefine) void read(true)
      } catch (reason) {
        if (!signal.aborted) setError(reason instanceof Error ? reason.message : '读取导图失败，请重试。')
      }
    }
    reload.current = () => {void read(true)}
    reload.current()
    return () => {
      clearTimeout(timer)
      request.abort()
      reload.current = ()=>{}
    }
  }, [jobId, active])
  return {map, error, retry:()=>reload.current()}
}
