import {lazy, Suspense, useEffect, useLayoutEffect, useRef, useState} from 'react'
import {ArrowLeft, AtSign, ChevronDown, LocateFixed, MessageSquarePlus, Sparkles} from 'lucide-react'
import {ApiError, newRequestId} from '../api'
import {platformUser} from '../account/session'
import {useApi} from '../useApi'
import ChatComposer from './ChatComposer'
import {briefLabel, hasPendingReply, postChat, readChat, type Chat, type ChatDraft, type ChatMessage, type ChatSummary} from './chatApi'
import type {SourceProps} from './TopicReport'
import type {Section} from './types'
import './survey-chat.css'

const date = new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})
const initialHistorySize = 3
const ReportPanel = lazy(() => import('./ReportPanel'))

type Props = SourceProps & {
  jobId:string; ready:boolean; sections:Section[]; suggestedTopic?:string
}
type Thread = {id:string; initial?:Chat}
type ThreadRead = {thread:Thread; chat?:Chat; error?:string}

function dateLabel(value:string) {
  return Number.isNaN(Date.parse(value)) ? '' : date.format(new Date(value))
}

function HistoryList({path,revision,disabled,onOpen}:{
  path:string; revision:number; disabled:boolean; onOpen:(id:string)=>void
}) {
  const [expanded,expand] = useState(false)
  const history = useApi<{chats:ChatSummary[]}>(path,revision,readChat)
  const records = history.data?.chats
  const visible = expanded ? records : records?.slice(0,initialHistorySize)
  return <section className="chat-history" aria-label="聊天记录">
    {history.error ? <div className="chat-load-error">
      <p role="alert">{history.error}</p><button type="button" onClick={history.retry}>重试</button>
    </div> : !records ? <p className="chat-hint" role="status">正在读取聊天记录…</p> :
    records.length ? <ul className="chat-history-list">
      {visible?.map(item => <li key={item.id}><button type="button" disabled={disabled} onClick={()=>onOpen(item.id)}>
        <span className="chat-history-title">{item.title}</span><time dateTime={item.updatedAt}>{dateLabel(item.updatedAt)}</time>
      </button></li>)}
    </ul> : <p className="chat-hint">这篇综述还没有对话。</p>}
    {records && records.length > initialHistorySize && <button className="chat-text-action" type="button"
      onClick={() => expand(value => !value)} aria-expanded={expanded}>
      {expanded ? '收起记录' : '查看全部（'+records.length+'）'}<ChevronDown size={14} aria-hidden="true"/>
    </button>}
  </section>
}

function ChatReply({message,sourceCurrent,onLocate}:{
  message:ChatMessage; sourceCurrent:boolean; onLocate:Props['onLocate']
}) {
  const sources = useRef<HTMLDivElement>(null)
  if (message.status === 'queued' || message.status === 'running') return <p className="chat-hint" role="status">正在整理回复…</p>
  if (message.status === 'failed') return <p className="chat-reply-error" role="alert">{message.error || '回复生成失败，可以再次发送问题。'}</p>
  const text = message.text.split(/(\[\d+\])/g)
  return <>
    <p className="chat-reply-text">{text.map((part,index) => {
      if (index % 2 === 0) return part
      const number = Number(part.slice(1,-1))
      if (number < 1 || number > message.sources.length) return part
      return <button key={index} className="chat-citation" type="button" aria-label={'查看原文依据 '+number} onClick={() => {
        const source = sources.current?.querySelectorAll('details')[number-1]
        if (source) {
          source.open = true
          source.querySelector('summary')?.focus({preventScroll:true})
          source.scrollIntoView({block:'nearest'})
        }
      }}>{part}</button>
    })}</p>
    {message.sources.length > 0 && <div className="chat-sources" ref={sources}>
      {message.sources.map((source,index) => <details key={index}>
        <summary>[{index+1}] {source.sectionTitle || '综述原文'} {source.page ? '· 第 '+source.page+' 页' : ''}</summary>
        <blockquote>{source.quote}</blockquote>
        {sourceCurrent && source.page != null && source.page > 0 &&
          <button className="chat-text-action" type="button" onClick={() =>
            onLocate(source.page!,source.blockIndex ?? undefined,source.sectionId ?? undefined)}>
            <LocateFixed size={14} aria-hidden="true"/>定位第 {source.page} 页原文
          </button>}
      </details>)}
    </div>}
  </>
}

function Conversation({chat,sections,onLocate}:{
  chat:Chat; sections:Section[]; onLocate:Props['onLocate']
}) {
  return <>
    {!chat.sourceCurrent && <p className="chat-hint">这段对话使用的综述版本已更新。</p>}
    <ol className="chat-messages">
      {chat.messages.map(message => <li className={'chat-message is-'+message.role} key={message.id}>
        {message.role === 'user' ? <>
          {(message.sectionIds.length > 0 || message.skill) && <ul className="chat-message-context" aria-label="引用内容">
            {message.sectionIds.map(id => <li className="chat-chip" key={id}>
              <AtSign size={13} aria-hidden="true"/><span>{sections.find(section=>section.id===id)?.title ?? id}</span>
            </li>)}
            {message.skill && <li className="chat-chip chat-skill"><Sparkles size={13} aria-hidden="true"/><span>{briefLabel}</span></li>}
          </ul>}
          {message.images.length > 0 && <div className="chat-images">
            {message.images.map(image => <a key={image.id} href={image.url} target="_blank" rel="noreferrer"
              title={image.name}><img src={image.url} alt={image.name} loading="lazy"/></a>)}
          </div>}
          {message.text && <p className="chat-reply-text">{message.text}</p>}
        </> : <ChatReply message={message} sourceCurrent={chat.sourceCurrent} onLocate={onLocate}/>}
      </li>)}
    </ol>
  </>
}

export default function SurveyChat({jobId,ready,sections,suggestedTopic,onLocate,references}:Props) {
  const username = platformUser()
  const path = '/api/jobs/'+encodeURIComponent(jobId)+'/chats'
  const [thread,setThread] = useState<Thread>()
  const [result,setResult] = useState<ThreadRead>()
  const [revision,setRevision] = useState(0)
  const [retry,setRetry] = useState(0)
  const [draftKey,setDraftKey] = useState(0)
  const [sending,setSending] = useState(false)
  const [sendError,setSendError] = useState('')
  const [reportTopic,setReportTopic] = useState<string|null>(null)
  const request = useRef<AbortController>(null)
  const lastAttempt = useRef<{id:string; threadId?:string; draft:ChatDraft}>(undefined)
  const scroll = useRef<HTMLDivElement>(null)
  const prompt = useRef<HTMLTextAreaElement>(null)
  const read = result?.thread === thread ? result : undefined
  const chat = read?.chat ?? thread?.initial
  const waiting = hasPendingReply(chat)
  const threadReady = !thread || Boolean(chat)
  const canContinue = ready && (!chat || chat.sourceCurrent)
  const latest = chat?.messages.at(-1)

  useEffect(() => () => request.current?.abort(), [])

  useEffect(() => {
    if (!thread || (thread.initial && !hasPendingReply(thread.initial))) return
    const controller = new AbortController()
    let timer:ReturnType<typeof setTimeout>
    async function readConversation(active:Thread) {
      try {
        const data = await readChat<Chat>(path+'/'+encodeURIComponent(active.id),controller.signal)
        if (controller.signal.aborted) return
        setResult({thread:active, chat:data})
        if (hasPendingReply(data)) timer = setTimeout(() => readConversation(active),1600)
      } catch (error) {
        if (!controller.signal.aborted) setResult(current => ({thread:active,
          chat:current?.thread===active ? current?.chat : undefined,
          error:error instanceof Error ? error.message : '读取对话失败'}))
      }
    }
    if (thread.initial) timer = setTimeout(() => readConversation(thread),800)
    else void readConversation(thread)
    return () => {controller.abort(); clearTimeout(timer)}
  }, [path,thread,retry])

  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = thread ? scroll.current.scrollHeight : 0
  }, [thread,latest?.id,latest?.status])

  function openThread(id?:string) {
    setThread(id ? {id} : undefined)
    setResult(undefined)
    setSendError('')
    setDraftKey(value => value + 1)
    lastAttempt.current = undefined
  }

  async function send(draft:ChatDraft) {
    if (request.current || waiting || !threadReady || !canContinue) return false
    const controller = new AbortController()
    request.current = controller
    setSending(true)
    setSendError('')
    const threadId = thread?.id
    if (lastAttempt.current?.draft !== draft || lastAttempt.current?.threadId !== threadId) {
      lastAttempt.current = {id:newRequestId(), threadId, draft}
    }
    try {
      const data = await postChat(path,draft,threadId,lastAttempt.current.id,controller.signal,username)
      if (controller.signal.aborted) return false
      setResult(undefined)
      setThread({id:data.id, initial:data})
      setRevision(value=>value+1)
      lastAttempt.current = undefined
      return true
    } catch (error) {
      if (controller.signal.aborted) return false
      setSendError(error instanceof Error ? error.message : '发送失败，请重试。')
      if (threadId && error instanceof ApiError && error.status === 409) {
        setThread({id:threadId})
      }
      return false
    } finally {
      request.current = null
      if (!controller.signal.aborted) setSending(false)
    }
  }

  return <>
  <div className="survey-chat" hidden={reportTopic !== null}>
    <header className="chat-header">
      {thread && <button className="chat-icon-button" type="button" aria-label="聊天记录" title="聊天记录" disabled={sending}
        onClick={()=>openThread()}><ArrowLeft size={18} aria-hidden="true"/></button>}
      <h3 title={chat?.title}>{thread ? chat?.title || '对话' : '聊天记录'}</h3>
      <button className="chat-icon-button" type="button" aria-label="新建对话" title="新建对话" disabled={sending}
        onClick={() => {openThread(); requestAnimationFrame(()=>prompt.current?.focus())}}><MessageSquarePlus size={18} aria-hidden="true"/></button>
    </header>
    <div className="chat-scroll" ref={scroll} tabIndex={0}>
      {thread ? <>
        {chat ? <div role="log" aria-label="对话消息"><Conversation chat={chat} sections={sections} onLocate={onLocate}/></div> :
          !read?.error && <p className="chat-hint" role="status">正在读取对话…</p>}
        {read?.error && <div className="chat-load-error"><p role="alert">{read.error}</p>
          <button type="button" onClick={()=>setRetry(value=>value+1)}>重试</button></div>}
      </> : <HistoryList path={path} revision={revision} disabled={sending} onOpen={openThread}/>}
    </div>
    <ChatComposer key={draftKey} promptRef={prompt} sections={sections} ready={ready}
      blocked={!canContinue || !threadReady || sending || waiting} waiting={sending || waiting} error={sendError} onSend={send}
      onReport={topic => setReportTopic(topic || suggestedTopic || '')}/>
  </div>
  {reportTopic !== null && <Suspense fallback={<p className="knowledge-empty" role="status">正在打开报告…</p>}>
    <ReportPanel jobId={jobId} ready={ready} initialTopic={reportTopic} onLocate={onLocate} references={references}
      onBack={() => {setReportTopic(null); requestAnimationFrame(()=>prompt.current?.focus())}}/>
  </Suspense>}
  </>
}
