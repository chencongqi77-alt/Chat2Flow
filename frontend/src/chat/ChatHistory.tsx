import {useEffect, useId, useRef, useState} from 'react'
import {Check, ChevronDown, MessageSquare, Pencil, X} from 'lucide-react'
import {useApi} from '../useApi'
import {chatLimits, readChat, renameChat, type ChatSummary} from './chatApi'

const initialCount=3
const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
const monthDay=new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric'})
function updatedLabel(value:string) {
  const date=new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const today=new Date(), yesterday=new Date(today)
  yesterday.setDate(today.getDate()-1)
  if (date.toDateString()===today.toDateString()) return '今天 '+clock.format(date)
  if (date.toDateString()===yesterday.toDateString()) return '昨天 '+clock.format(date)
  return (date.getFullYear()===today.getFullYear()?'':date.getFullYear()+'年')+monthDay.format(date)
}

type NameProps = {path:string; username:string; record:ChatSummary; disabled:boolean}

function NameEditor({path,username,record,title,onDone}:Pick<NameProps,'path'|'username'|'record'> & {
  title:string; onDone:(saved?:string)=>void
}) {
  const [draft,setDraft]=useState(title)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const input=useRef<HTMLInputElement>(null)
  const composing=useRef(false)
  const request=useRef<AbortController>(null)
  const hintId=useId()
  const clean=draft.trim().replace(/\s+/gu,' ')
  const invalid=!clean ? '请输入对话名称。' : Array.from(clean).length>chatLimits.title ? '对话名称最多 60 个字符。' : ''
  useEffect(()=>{
    input.current?.focus({preventScroll:true})
    input.current?.select()
    return ()=>request.current?.abort()
  },[])

  async function save() {
    if (request.current || composing.current || invalid) return
    if (clean===title) {onDone();return}
    const controller=new AbortController()
    request.current=controller
    setBusy(true);setError('')
    try {
      const saved=await renameChat(path,record.id,clean,controller.signal,username)
      if (!controller.signal.aborted) onDone(saved.title)
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '未能保存，请重试。')
    } finally {
      request.current=null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return <form className="chat-name-form" aria-label="重命名对话" aria-busy={busy}
    onSubmit={event=>{event.preventDefault();void save()}} onKeyDown={event=>{
      if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode===229) {
        if (event.key==='Enter') event.preventDefault()
        return
      }
      if (event.key==='Escape' && !busy) {event.preventDefault();onDone()}
    }}>
    <div className="chat-name-fields">
      <input ref={input} type="text" aria-label="对话名称" value={draft} readOnly={busy}
        onCompositionStart={()=>{composing.current=true}} onCompositionEnd={()=>{composing.current=false}}
        aria-invalid={Boolean(invalid)} aria-describedby={invalid||error ? hintId : undefined}
        onChange={event=>{setDraft(event.target.value);setError('')}}/>
      <button className="chat-icon-button chat-name-save" type="submit" aria-label="保存名称" title="保存名称" disabled={busy||!!invalid}><Check size={17}/></button>
      <button className="chat-icon-button" type="button" aria-label="取消重命名" title="取消重命名" disabled={busy} onClick={()=>onDone()}><X size={16}/></button>
    </div>
    {(invalid||error) && <p id={hintId} className="chat-name-error" role="alert">{invalid||error}</p>}
  </form>
}

export function ChatName({path,username,record,disabled,title=record.title,editing,onEdit,onSave,onOpen}:NameProps & {
  title?:string; editing:boolean; onEdit:(id:string|null)=>void; onSave:(title:string)=>void; onOpen?:(id:string)=>void
}) {
  const trigger=useRef<HTMLButtonElement>(null)
  function finish(saved?:string) {
    if (saved!==undefined) onSave(saved)
    onEdit(null)
    requestAnimationFrame(()=>trigger.current?.focus({preventScroll:true}))
  }
  return <div className={onOpen?'chat-history-row':'chat-current-title'}>
    {editing ? <NameEditor path={path} username={username} record={record} title={title} onDone={finish}/> : <>
      {onOpen ? <button className="chat-history-open" type="button" disabled={disabled} onClick={()=>onOpen(record.id)}>
        <MessageSquare size={16} strokeWidth={1.65} aria-hidden="true"/>
        <span className="chat-history-copy"><span className="chat-history-title" title={title}>{title}</span>
          <time dateTime={record.updatedAt}>{updatedLabel(record.updatedAt)}</time></span>
      </button> : <h3 title={title}>{title}</h3>}
      <button ref={trigger} className="chat-icon-button chat-rename" type="button" disabled={disabled}
        aria-label={onOpen?'重命名「'+title+'」':'重命名对话'} title="重命名对话" onClick={()=>onEdit(record.id)}><Pencil size={15}/></button>
    </>}
  </div>
}

export function ChatHistory({path,username,revision,disabled,onOpen}:{
  path:string; username:string; revision:number; disabled:boolean; onOpen:(id:string)=>void
}) {
  const [expanded,expand]=useState(false)
  const [editing,setEditing]=useState<string|null>(null)
  const [renamed,setRenamed]=useState<Record<string,string>>({})
  const history=useApi<{chats:ChatSummary[]}>(path,revision,readChat)
  const records=history.data?.chats
  const visible=expanded ? records : records?.slice(0,initialCount)
  return <section className="chat-history" aria-label="对话记录">
    {history.error ? <div className="chat-load-error">
      <p role="alert">{history.error}</p><button type="button" onClick={history.retry}>重新加载</button>
    </div> : !records ? <p className="chat-hint" role="status">正在读取对话…</p> :
      records.length ? <ul className="chat-history-list">
        {visible?.map(item=><li key={item.id}><ChatName path={path} username={username} record={item} disabled={disabled}
          title={renamed[item.id]} editing={editing===item.id} onEdit={setEditing} onOpen={onOpen}
          onSave={title=>setRenamed(current=>({...current,[item.id]:title}))}/></li>)}
      </ul> : <div className="chat-history-empty"><h4>还没有对话</h4><p>在下方提问，或选中 PDF 原文后点「问 AI」。</p></div>}
    {records && records.length>initialCount && <button className="chat-text-action" type="button"
      onClick={()=>expand(value=>!value)} aria-expanded={expanded}>
      {expanded?'收起记录':'查看全部（'+records.length+'）'}<ChevronDown size={14} aria-hidden="true"/>
    </button>}
  </section>
}
