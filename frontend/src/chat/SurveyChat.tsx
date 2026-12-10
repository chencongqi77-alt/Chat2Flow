import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react'
import {ArrowLeft, AtSign, LocateFixed, Plus, NotebookPen, Sparkles} from 'lucide-react'
import {ApiError, newRequestId} from '../api'
import {platformUser} from '../account/session'
import ChatComposer from './ChatComposer'
import {ChatHistory, ChatName} from './ChatHistory'
import {hasPendingReply, postChat, type Chat, type ChatDraft, type ChatMessage} from './chatApi'
import ChatMarkdown from './ChatMarkdown'
import {noteFromReply} from './answerContent'
import {pageLabel, readQuestion, type PdfSelection} from './readingPrompts'
import type {AnswerEntry, NoteProgress} from '../reading/notes/notebook'
import {mergeTurn,useConversation,type Thread} from './useConversation'
import type {Section} from '../reading/types'
import './survey-chat.css'

export type SurveyChatProps = {
  jobId:string; ready:boolean; sections:Section[]
  onLocate:(page:number,blockIndex?:number,sectionId?:string)=>void
  quote:PdfSelection|null; clearQuote:(quote:PdfSelection)=>void
  notes:{progress:NoteProgress;busy:boolean;save:(entry:AnswerEntry)=>void;open:(key:string)=>void}
}

type ConversationTools=Pick<SurveyChatProps,'sections'|'onLocate'|'notes'>
function ChatReply({message,question,sourceCurrent,onLocate,notes,sections}:ConversationTools & {
  message:ChatMessage; question?:ChatMessage; sourceCurrent:boolean
}) {
  const sources = useRef<HTMLDivElement>(null)
  const showSource=useCallback((number:number)=>{
    const source=sources.current?.querySelectorAll('details')[number-1]
    if(!source)return
    source.open=true
    source.querySelector('summary')?.focus({preventScroll:true})
    source.scrollIntoView({block:'nearest'})
  },[])
  if (message.status === 'queued') return <p className="chat-hint" role="status">已提交，正在排队…</p>
  if (message.status === 'running') return <p className="chat-hint" role="status">正在处理本轮问题…</p>
  if (message.status === 'failed') return <p className="chat-reply-error" role="alert">{message.error || '回复生成失败，可以再次发送问题。'}</p>
  const key='chat-'+message.id
  const state=notes.progress[key]
  return <>
    <ChatMarkdown text={message.text} sourceCount={message.sources.length} onSource={showSource}/>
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
    {sourceCurrent && question?.role==='user' && message.text && <div className="chat-save" aria-live="polite">
      {state==='saved' ? <><span>已存入笔记</span><button type="button" className="chat-text-action" onClick={()=>notes.open(key)}>查看笔记</button></> :
        <button type="button" disabled={notes.busy} className="chat-text-action"
          onClick={()=>notes.save(noteFromReply(key,message,question,sections))}>
          <NotebookPen size={14} aria-hidden="true"/>{state==='saving'?'正在保存…':state==='failed'?'重试保存':'保存至笔记'}
        </button>}
      {state==='failed' && <><span role="alert">未能保存</span><button type="button" className="chat-text-action" onClick={()=>notes.open(key)}>查看笔记</button></>}
    </div>}
  </>
}

function Conversation({chat,sections,onLocate,notes}:ConversationTools & {chat:Chat}) {
  return <>
    {!chat.sourceCurrent && <p className="chat-hint">这段对话使用的综述版本已更新。</p>}
    <ol className="chat-messages">
      {chat.messages.map((message,index) => {
        const {label,text,quote}=readQuestion(message)
        return <li className={'chat-message is-'+message.role} key={message.id}>
        {message.role === 'user' ? <>
          {(message.sectionIds.length > 0 || label) && <ul className="chat-message-context" aria-label="引用内容">
            {message.sectionIds.map(id => <li className="chat-chip" key={id}>
              <AtSign size={13} aria-hidden="true"/><span>{sections.find(section=>section.id===id)?.title ?? id}</span>
            </li>)}
            {label && <li className="chat-chip chat-skill"><Sparkles size={13} aria-hidden="true"/><span>{label}</span></li>}
          </ul>}
          {quote && <details className="chat-quoted-text"><summary>PDF · {pageLabel(quote)}</summary><p>{quote.text}</p></details>}
          {message.images.length > 0 && <div className="chat-images">
            {message.images.map(image => <a key={image.id} href={image.url} target="_blank" rel="noreferrer"
              title={image.name}><img src={image.url} alt={image.name} loading="lazy"/></a>)}
          </div>}
          {text && <p className="chat-reply-text">{text}</p>}
        </> : <ChatReply message={message} question={chat.messages[index-1]} sourceCurrent={chat.sourceCurrent} onLocate={onLocate} sections={sections} notes={notes}/>}
      </li>})}
    </ol>
  </>
}

export default function SurveyChat({jobId,ready,sections,onLocate,quote,clearQuote,notes}:SurveyChatProps) {
  const username = platformUser()
  const path = '/api/jobs/'+encodeURIComponent(jobId)+'/chats'
  const [thread,setThread] = useState<Thread>()
  const [revision,setRevision] = useState(0)
  const [editingTitle,setEditingTitle] = useState<string|null>(null)
  const [savedTitle,setSavedTitle] = useState<string>()
  const [draftKey,setDraftKey] = useState(0)
  const [sending,setSending] = useState(false)
  const [sendError,setSendError] = useState('')
  const request = useRef<AbortController>(null)
  const lastAttempt = useRef<{id:string; threadId?:string; draft:ChatDraft}>(undefined)
  const scroll = useRef<HTMLDivElement>(null)
  const prompt = useRef<HTMLTextAreaElement>(null)
  const {chat,error,retry,loadOlder,olderPending,olderError}=useConversation(path,thread)
  const waiting = hasPendingReply(chat)
  const threadReady = !thread || Boolean(chat)
  const canContinue = ready && (!chat || chat.sourceCurrent)
  const latest = chat?.messages.at(-1)

  useEffect(() => () => request.current?.abort(), [])

  useLayoutEffect(() => {
    const pane=scroll.current
    if(!pane)return
    pane.scrollTop=thread ? pane.scrollHeight : 0
    const reply=pane.querySelector('.chat-message.is-assistant:last-child')
    if(reply&&reply.clientHeight>pane.clientHeight) pane.scrollTop+=reply.getBoundingClientRect().top-pane.getBoundingClientRect().top-12
  }, [thread,latest?.id,latest?.status])

  function openThread(id?:string) {
    setEditingTitle(null)
    setSavedTitle(undefined)
    setThread(id ? {id} : undefined)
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
      setThread({id:data.id,initial:mergeTurn(chat,data)})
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

  return <div className="survey-chat">
    <header className="chat-header">
      {thread && !editingTitle && <button className="chat-icon-button" type="button" aria-label="返回对话记录" title="返回对话记录" disabled={sending}
        onClick={()=>openThread()}><ArrowLeft size={18} aria-hidden="true"/></button>}
      {thread && chat ? <ChatName key={thread.id} record={chat} path={path} username={username} disabled={sending}
        title={savedTitle} editing={editingTitle===thread.id} onSave={setSavedTitle} onEdit={setEditingTitle}/> : <h3>{thread?'正在打开对话…':'最近对话'}</h3>}
      {!editingTitle && <button className={thread?'chat-icon-button':'chat-new'} type="button" aria-label="新建对话" title="新建对话" disabled={sending}
        onClick={() => {openThread(); requestAnimationFrame(()=>prompt.current?.focus())}}><Plus size={17} aria-hidden="true"/>{!thread && '新建对话'}</button>}
    </header>
    <div className="chat-scroll" ref={scroll} tabIndex={0}>
      {thread ? <>
        {chat?.hasMore && <button className="chat-text-action" disabled={olderPending || sending} onClick={loadOlder}>读取更早的消息</button>}
        {olderError && <p role="alert">{olderError}</p>}
        {chat ? <div role="log" aria-label="对话消息"><Conversation chat={chat} sections={sections} onLocate={onLocate} notes={notes}/></div> :
          !error && <p className="chat-hint" role="status">正在读取对话…</p>}
        {error && <div className="chat-load-error"><p role="alert">{error}</p>
          <button type="button" onClick={retry}>重试</button></div>}
      </> : <ChatHistory key={draftKey} path={path} username={username} revision={revision} disabled={sending} onOpen={openThread}/>}
    </div>
    <ChatComposer key={draftKey} promptRef={prompt} sections={sections} ready={ready} quote={quote} clearQuote={clearQuote}
      blocked={!canContinue || !threadReady || sending || waiting} waiting={sending || waiting} error={sendError} onSend={send}/>
  </div>
}
