import {useEffect, useRef, useState, type FormEvent} from 'react'
import {sessionPost} from '../api'
import './translation-box.css'

export default function TranslationBox({jobId}:{jobId:string}) {
  const [source, setSource] = useState('')
  const [translation, setTranslation] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const request = useRef<symbol | null>(null)

  useEffect(() => () => {request.current = null}, [jobId])

  async function translate(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = source.trim()
    if (!text || request.current) return
    const current = Symbol()
    request.current = current
    setError('')
    setTranslation('')
    setPending(true)
    try {
      const body = await sessionPost<{text?:string}>('/api/jobs/' + encodeURIComponent(jobId) + '/translation', {text})
      if (request.current !== current) return
      if (typeof body?.text !== 'string' || !body.text.trim()) throw new Error('未收到译文，请重试。')
      setTranslation(body.text)
    } catch (reason) {
      if (request.current === current) setError(reason instanceof TypeError ? '无法连接翻译服务，请重试。'
        : reason instanceof Error ? reason.message : '翻译失败，请重试。')
    } finally {
      if (request.current === current) {
        request.current = null
        setPending(false)
      }
    }
  }

  return <section className="reading-translation">
    <form className="reading-tool-form" onSubmit={translate}>
      <label>待翻译的原文
        <textarea rows={6} maxLength={3000} required disabled={pending} value={source}
          placeholder="粘贴论文原文，最多 3000 字" onChange={event => {
            setSource(event.target.value)
            setTranslation('')
            setError('')
          }}/>
      </label>
      <button type="submit" disabled={pending || !source.trim()}>{pending ? '正在翻译…' : '翻译成中文'}</button>
    </form>
    {error && <p className="reading-translation-error" role="alert">{error}</p>}
    <div role="status" aria-live="polite">
      {translation && <><h3>中文译文</h3><p className="reading-translation-result" lang="zh-CN">{translation}</p></>}
    </div>
  </section>
}
