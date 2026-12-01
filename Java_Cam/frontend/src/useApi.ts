import {useCallback, useEffect, useState} from 'react'
import {getJson} from './api'

type Result<T> = {path:string; revision:number; attempt:number; data?:T; error?:string}

export function useApi<T>(path:string|null, revision=0, load=getJson<T>) {
  const [result,setResult] = useState<Result<T>>()
  const [attempt,setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt(value => value + 1), [])

  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    const {signal} = controller
    load(path,signal).then(data => {
      if (!signal.aborted) setResult({path,revision,attempt,data})
    }).catch(error => {
      if (!signal.aborted) setResult({path,revision,attempt,error:error instanceof Error ? error.message : '服务暂时不可用'})
    })
    return () => controller.abort()
  }, [path,revision,attempt,load])

  const current = result?.path === path && result.revision === revision && result.attempt === attempt ? result : undefined
  return {data:current?.data, error:current?.error, retry}
}
