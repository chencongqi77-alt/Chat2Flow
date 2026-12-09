import {useEffect, useRef, useState, type FormEvent, type ReactNode} from 'react'
import {Ellipsis, Pencil, Trash2, X} from 'lucide-react'
import {checkResponse, fetchWithSession} from '../api'
import {PERSONAL_WORKBENCHES_API} from '../workbench/types'

export type RecentItem = {
  id:string; kind:'workbench' | 'reading'; title:string; description?:string
}
export type RecentManagement = {item:RecentItem; action:'edit' | 'delete'}

export function RecentMenu({item,onManage}:{item:RecentItem; onManage:(management:RecentManagement)=>void}) {
  return <CardMenu menuId={`recent-${item.kind}-${item.id}`} label={`管理 ${item.title}`}>
    <button type="button" onClick={() => onManage({item, action:'edit'})}><Pencil size={15} aria-hidden="true"/>更改</button>
    <button type="button" className="account-delete-action" onClick={() => onManage({item, action:'delete'})}>
      <Trash2 size={15} aria-hidden="true"/>{item.kind === 'workbench' ? '删除' : '移除记录'}
    </button>
  </CardMenu>
}

export function CardMenu({menuId,label,children}:{menuId:string; label:string; children:ReactNode}) {
  const [open,setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    function outside(event:PointerEvent) {
      if (event.target instanceof Node && !box.current?.contains(event.target)) setOpen(false)
    }
    function escape(event:KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false)
        toggle.current?.focus()
      }
    }
    document.addEventListener('pointerdown',outside)
    document.addEventListener('keydown',escape)
    return () => {
      document.removeEventListener('pointerdown',outside)
      document.removeEventListener('keydown',escape)
    }
  }, [open])

  function close() {
    setOpen(false)
    toggle.current?.focus()
  }

  return <div ref={box} className="account-card-menu">
    <button ref={toggle} type="button" className="account-card-menu-toggle" aria-label={label}
      aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={() => setOpen(value => !value)}>
      <Ellipsis size={19} aria-hidden="true"/>
    </button>
    {open && <div id={menuId} className="account-card-menu-actions" role="group" aria-label="管理操作" onClick={close}>
      {children}
    </div>}
  </div>
}

export default function ManageRecent({management:{item,action},username,onCancel,onDone}: {
  management:RecentManagement; username:string; onCancel:()=>void; onDone:()=>void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const active = useRef<AbortController>(null)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const workbench = item.kind === 'workbench'
  const editing = action === 'edit'
  const heading = editing ? workbench ? '更改工作台' : '更改精读记录' : workbench ? '删除工作台' : '移除精读记录'

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) {
      element.showModal()
      element.querySelector('input')?.focus()
    }
    return () => active.current?.abort()
  }, [])

  function cancel() {
    if (active.current) return
    dialog.current?.close()
    onCancel()
  }

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (active.current) return
    const controller = new AbortController()
    let options:RequestInit = {method:'DELETE',signal:controller.signal}
    if (editing) {
      const data = new FormData(event.currentTarget)
      const title = String(data.get('title') ?? '').trim()
      const description = String(data.get('description') ?? '').trim()
      if (!title) {
        setError('请输入标题。')
        return
      }
      const changes = !workbench && title === item.title ? {description} : {title,description}
      options = {method:'PATCH',signal:controller.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(changes)}
    }
    active.current = controller
    setBusy(true)
    setError('')
    try {
      const base = workbench ? PERSONAL_WORKBENCHES_API : '/api/reading-history'
      await checkResponse(await fetchWithSession(`${base}/${encodeURIComponent(item.id)}`,options,username),
        editing ? '保存失败，请重试。' : '操作失败，请重试。')
      if (!controller.signal.aborted) {
        dialog.current?.close()
        onDone()
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '操作失败，请重试。')
    } finally {
      active.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return <dialog ref={dialog} className="account-create-dialog account-manage-dialog" aria-labelledby="account-manage-title"
    onCancel={event => {event.preventDefault(); cancel()}}>
    <form onSubmit={submit} aria-busy={busy}>
      <header>
        <h2 id="account-manage-title">{heading}</h2>
        <button className="account-dialog-close" type="button" aria-label="关闭" onClick={cancel} disabled={busy}><X size={19}/></button>
      </header>
      {editing ? <>
        <div className="account-create-field">
          <label htmlFor="account-manage-name">标题</label>
          <input id="account-manage-name" name="title" defaultValue={item.title} maxLength={workbench ? 120 : 160} required disabled={busy}/>
        </div>
        <div className="account-create-field">
          <label htmlFor="account-manage-description">简介</label>
          <textarea id="account-manage-description" name="description" defaultValue={item.description ?? ''} rows={3} maxLength={2000} disabled={busy}/>
        </div>
      </> : <p className="account-manage-confirm">{workbench ? `将删除「${item.title}」及其附件。` : `将从个人中心移除「${item.title}」的精读记录。`}</p>}
      {error && <p role="alert" className="account-error">{error}</p>}
      <footer>
        <button className="account-action account-action-secondary" type="button" disabled={busy} onClick={cancel}>取消</button>
        <button className={`account-action ${editing ? 'account-action-primary' : 'account-action-danger'}`} type="submit" disabled={busy}>
          {busy ? '处理中…' : editing ? '保存' : workbench ? '删除工作台' : '移除记录'}
        </button>
      </footer>
    </form>
  </dialog>
}
