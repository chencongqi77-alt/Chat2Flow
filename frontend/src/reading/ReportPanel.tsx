import {useEffect, useRef, useState, type FormEvent} from 'react'
import {ArrowLeft, Download, FileChartColumnIncreasing, History} from 'lucide-react'
import {getJson, newRequestId, sessionPost} from '../api'
import {useApi} from '../useApi'
import {platformUser} from '../account/session'
import TopicReport, {type Report, type SourceProps} from './TopicReport'
import './report-panel.css'

type RecordItem = {
  id:string; topic:string; intent:string; status:'queued'|'running'|'ready'|'failed'; createdAt:string; error:string|null
}
type ReportRecord = RecordItem & {report:Report|null; sourceCurrent?:boolean}
type View = {kind:'compose'} | {kind:'history'} | {kind:'detail'; id:string; initial?:ReportRecord}
type Submission = {topic:string; intent:string; requestId:string}
const states = {queued:'等待生成',running:'生成中',ready:'已完成',failed:'生成失败'}
const date = new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit'})
const limits = {topic:500, intent:2000}

function downloadReport(report:Report) {
  const title = Array.from(report.title.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g,'-').trim()).slice(0,56).join('')
  const url = URL.createObjectURL(new Blob([report.markdown],{type:'text/markdown;charset=utf-8'}))
  const link = document.createElement('a')
  link.href = url
  link.download = title ? '专题报告-'+title+'.md' : '专题报告.md'
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url),1000)
}

function ReportHistory({path,onRead}:{path:string; onRead:(id:string)=>void}) {
  const history = useApi<{reports:RecordItem[]}>(path)
  if (history.error) return <div className="account-state"><p role="alert">{history.error}</p><button type="button" onClick={history.retry}>重试</button></div>
  if (!history.data) return <p className="account-hint" role="status">正在读取历史报告…</p>
  if (!history.data.reports.length) return <p className="account-hint">你还没有为这篇综述生成报告。</p>
  return <ul className="report-history" aria-label="历史报告">{history.data.reports.map(item => <li key={item.id}>
    <button type="button" onClick={() => onRead(item.id)}><strong>{item.topic}</strong>
      <small><time dateTime={item.createdAt}>{date.format(new Date(item.createdAt))}</time> · {states[item.status]}</small>
    </button>
  </li>)}</ul>
}

function ReportDetail({path,initial,...sources}:SourceProps & {path:string; initial?:ReportRecord}) {
  const [record,setRecord] = useState(initial)
  const [error,setError] = useState('')
  const [attempt,setAttempt] = useState(0)
  useEffect(() => {
    if (initial?.status === 'ready' || initial?.status === 'failed') return
    const controller = new AbortController()
    let timer:ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const result = await getJson<ReportRecord>(path, controller.signal)
        if (controller.signal.aborted) return
        setRecord(result)
        setError('')
        if (result.status === 'queued' || result.status === 'running') timer = setTimeout(poll, 3000)
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '读取报告失败')
      }
    }
    if (initial && !attempt) timer = setTimeout(poll,1200)
    else void poll()
    return () => {controller.abort(); clearTimeout(timer)}
  }, [path,initial,attempt])
  if (error) return <div className="account-state"><p role="alert">{error}</p><button type="button" onClick={() => setAttempt(n=>n+1)}>重新读取</button></div>
  if (!record) return <p className="account-hint" role="status">正在读取报告…</p>
  const report = record.report
  return <>
    <div className="report-request"><small>研究主题</small><strong>{record.topic}</strong>{record.intent && <p>{record.intent}</p>}</div>
    {record.status === 'failed' ? <div className="account-state">
      <p role="alert">{record.error || '报告生成失败'}</p>
    </div> : record.status === 'ready' && report ? <>
      {report.markdown && <button className="report-download" type="button" onClick={() => downloadReport(report)}>
        <Download size={16} aria-hidden="true"/>下载 Markdown
      </button>}
      <TopicReport report={report} sourceCurrent={record.sourceCurrent !== false} {...sources}/>
    </> :
      <p role="status" className="account-hint">{states[record.status]}，你可以继续阅读并稍后从历史报告查看。</p>}
  </>
}

export default function ReportPanel({jobId,ready,initialTopic,onBack,...sources}:SourceProps & {
  jobId:string; ready:boolean; initialTopic:string; onBack:()=>void
}) {
  const [view,setView] = useState<View>({kind:'compose'})
  const [topic,setTopic] = useState(initialTopic.length <= limits.topic ? initialTopic : '')
  const [intent,setIntent] = useState('')
  const [submitting,setSubmitting] = useState(false)
  const [error,setError] = useState('')
  const topicInput = useRef<HTMLInputElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const request = useRef<AbortController>(null)
  const lastSubmission = useRef<Submission>(undefined)
  const username = platformUser()
  const path = '/api/jobs/'+encodeURIComponent(jobId)+'/reports'
  const canSubmit = ready && !submitting && Boolean(topic.trim())

  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => {
    scroll.current?.scrollTo(0,0)
    if (view.kind === 'compose') topicInput.current?.focus()
  }, [view.kind])

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSubmit || request.current) return
    const normalizedTopic = topic.trim()
    const normalizedIntent = intent.trim()
    let submission = lastSubmission.current
    if (!submission || submission.topic !== normalizedTopic || submission.intent !== normalizedIntent) {
      submission = {topic:normalizedTopic, intent:normalizedIntent, requestId:newRequestId()}
      lastSubmission.current = submission
    }
    const controller = new AbortController()
    request.current = controller
    setSubmitting(true)
    setError('')
    try {
      const record = await sessionPost<ReportRecord>(path,submission,controller.signal,username)
      if (controller.signal.aborted) return
      setView({kind:'detail',id:record.id,initial:record})
      setTopic('')
      setIntent('')
      lastSubmission.current = undefined
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '无法提交报告，请重试。')
    } finally {
      request.current = null
      if (!controller.signal.aborted) setSubmitting(false)
    }
  }

  return <section className="report-panel" aria-label="专题报告">
    <header className="chat-header">
      <button className="chat-icon-button" type="button" aria-label="返回 AI 对话" title="返回 AI 对话" onClick={onBack}
        disabled={submitting}><ArrowLeft size={18} aria-hidden="true"/></button>
      <h3>{view.kind === 'history' ? '历史报告' : '专题报告'}</h3>
      {view.kind === 'history' ?
        <button className="report-mode" type="button" onClick={() => setView({kind:'compose'})}>
          <FileChartColumnIncreasing size={16} aria-hidden="true"/>新建报告
        </button> :
        <button className="report-mode" type="button" onClick={() => setView({kind:'history'})} disabled={submitting}>
          <History size={16} aria-hidden="true"/>历史报告
        </button>}
    </header>
    <div className="report-panel-body" ref={scroll}>
      {view.kind === 'compose' ? <form className="reading-tool-form report-form" aria-label="报告需求" onSubmit={submit}>
        <label><span>研究主题</span><input ref={topicInput} value={topic} maxLength={limits.topic} required readOnly={submitting}
          placeholder="例如，稠密检索如何匹配语义？" onChange={event => setTopic(event.target.value)}/></label>
        <label><span>研究意图（可选）</span><textarea rows={4} value={intent} maxLength={limits.intent} readOnly={submitting}
          placeholder="希望解答哪些问题，或比较哪些方法？" onChange={event => setIntent(event.target.value)}/></label>
        <button className="report-submit" type="submit" disabled={!canSubmit}>
          <FileChartColumnIncreasing size={16} aria-hidden="true"/>{submitting ? '正在提交…' : '生成报告'}
        </button>
        {error && <p className="report-error" role="alert">{error}</p>}
        {!ready && <p className="account-hint" role="status">原文准备好后即可生成报告。</p>}
      </form> : view.kind === 'history' ? <ReportHistory path={path} onRead={id => setView({kind:'detail',id})}/> :
        <ReportDetail key={view.id} path={path+'/'+encodeURIComponent(view.id)} initial={view.initial} {...sources}/>}
    </div>
  </section>
}
