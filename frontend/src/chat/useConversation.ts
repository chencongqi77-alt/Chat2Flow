import {useEffect, useRef, useState} from 'react'
import {hasPendingReply, readChat, type Chat, type ChatMessage} from './chatApi'

export type Thread = {id:string; initial?:Chat}
type Read = {thread:Thread;chat?:Chat;error?:string}
type Status = {turnId:string|null;status:ChatMessage['status']|null;sourceCurrent:boolean}
const pageSize=25

export function mergeTurn(chat:Chat|undefined,update:Chat):Chat {
  if (!chat || chat.id!==update.id) return update
  const messages=new Map(chat.messages.map(message=>[message.id,message]))
  for (const message of update.messages) messages.set(message.id,message)
  return {...update,hasMore:chat.hasMore,messages:[...messages.values()]}
}

export function useConversation(path:string,thread?:Thread) {
  const [result,setResult]=useState<Read>()
  const [attempt,setAttempt]=useState(0)
  const [olderPending,setOlderPending]=useState(false)
  const [olderError,setOlderError]=useState('')
  const previousRequest=useRef<AbortController>(null)
  const read=result?.thread===thread ? result : undefined
  const chat=read?.chat ?? thread?.initial
  const base=path+'/'+encodeURIComponent(thread?.id ?? '')

  useEffect(()=>{
    setOlderPending(false); setOlderError('')
    return ()=>{previousRequest.current?.abort();previousRequest.current=null}
  },[thread])
  useEffect(()=>{
    if (!thread) return
    const active=thread
    const controller=new AbortController()
    const {signal}=controller
    let timer:ReturnType<typeof setTimeout>
    let delay=800
    function fail(error:unknown) {
      if (signal.aborted) return
      setResult(current=>({thread:active,chat:current?.thread===active ? current.chat : active.initial,
        error:error instanceof Error ? error.message : '读取对话失败'}))
    }
    async function poll(pending:ChatMessage, turnId:string|undefined) {
      const status=await readChat<Status>(base+'/status',signal)
      if (signal.aborted) return
      if (status.turnId===turnId && (status.status==='queued' || status.status==='running')) {
        const nextStatus=status.status
        setResult(current=>{
          const view=current?.thread===active ? current.chat : active.initial
          const last=view?.messages.at(-1)
          if (!view || !last || last.id!==pending.id || last.status===nextStatus) return current
          return {thread:active,chat:{...view,messages:[...view.messages.slice(0,-1),{...last,status:nextStatus}]}}
        })
        delay=Math.min(5000,Math.round(delay*1.6))
        timer=setTimeout(()=>void poll(pending,turnId).catch(fail),delay)
        return
      }
      let cursor=pending.cursor-1
      let update:Chat
      do {
        update=await readChat<Chat>(base+'/messages?after='+cursor+'&limit='+pageSize,signal)
        if (signal.aborted) return
        cursor=update.nextCursor
        const page=update
        setResult(current=>({thread:active,chat:mergeTurn(current?.thread===active ? current.chat : active.initial,page)}))
      } while (update.hasMore)
      schedule(update)
    }
    function schedule(view:Chat) {
      if (!hasPendingReply(view)) return
      const pending=view.messages.at(-1)!
      const turn=view.messages.at(-2)?.id
      timer=setTimeout(()=>void poll(pending,turn).catch(fail),delay)
    }
    async function open() {
      if (active.initial) {schedule(active.initial);return}
      const view=await readChat<Chat>(base+'/messages?before=9223372036854775807&limit='+pageSize,signal)
      if (signal.aborted) return
      setResult({thread:active,chat:view})
      schedule(view)
    }
    void open().catch(fail)
    return ()=>{controller.abort();clearTimeout(timer)}
  },[base,thread,attempt])

  async function loadOlder() {
    if (!thread || !chat?.hasMore || previousRequest.current) return
    const before=chat.messages[0].cursor
    const controller=new AbortController()
    previousRequest.current=controller
    setOlderPending(true);setOlderError('')
    try {
      const page=await readChat<Chat>(base+'/messages?before='+before+'&limit='+pageSize,controller.signal)
      if (controller.signal.aborted) return
      setResult(current=>{
        const latest=current?.thread===thread ? current.chat ?? chat : chat
        return {thread,chat:{...mergeTurn(page,latest),hasMore:page.hasMore},error:current?.error}
      })
    } catch (error) {
      if (!controller.signal.aborted) setOlderError(error instanceof Error ? error.message : '读取历史消息失败')
    } finally {
      if (!controller.signal.aborted) {previousRequest.current=null;setOlderPending(false)}
    }
  }
  return {chat,error:read?.error,retry:()=>setAttempt(n=>n+1),loadOlder,olderPending,olderError}
}
