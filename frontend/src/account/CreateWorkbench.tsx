import {useEffect, useRef, useState, type ChangeEvent, type FormEvent} from 'react'
import {Paperclip, X} from 'lucide-react'
import {fetchWithSession, newRequestId, responseJson} from '../api'
import {PERSONAL_WORKBENCHES_API, type PersonalWorkbenchDetail} from '../workbench/types'

const maxFiles = 8
const maxFileBytes = 8 * 1024 * 1024
const maxTotalBytes = 24 * 1024 * 1024
type Attachment = {id:string; file:File}

export default function CreateWorkbench({username, onCancel, onCreated}: {
  username:string; onCancel:()=>void; onCreated:(id:string)=>void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const request = useRef<AbortController>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [attachments,setAttachments] = useState<Attachment[]>([])
  const [attachmentError,setAttachmentError] = useState('')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) {
      element.showModal()
      element.querySelector('input')?.focus()
    }
    return () => request.current?.abort()
  }, [])

  function cancel() {
    if (request.current) return
    dialog.current?.close()
    onCancel()
  }

  function addAttachments(event:ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const selected = Array.from(input.files ?? [])
    input.value = ''
    if (!selected.length) return
    const files = [...attachments.map(({file}) => file), ...selected]
    const invalidFile = selected.find(file => !file.size || file.size > maxFileBytes || file.name.length > 160)
    if (invalidFile) {
      setAttachmentError(`${invalidFile.name} 无法添加。请选择非空且不超过 8 MiB 的文件，文件名最多 160 个字符。`)
      return
    }
    if (files.length > maxFiles || files.reduce((bytes,file) => bytes + file.size,0) > maxTotalBytes) {
      setAttachmentError('最多可添加 8 个文件，合计不超过 24 MiB。')
      return
    }
    setAttachmentError('')
    const added = selected.map(file => ({id:newRequestId(),file}))
    setAttachments(current => [...current,...added])
  }

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (request.current) return
    const fields = new FormData(event.currentTarget)
    for (const name of ['url','title','description','instructions']) {
      fields.set(name,String(fields.get(name) ?? '').trim())
    }
    for (const {file} of attachments) fields.append('attachments',file)
    if (![...fields.values()].some(Boolean)) {
      setError('请填写工作台信息或添加附件。')
      return
    }
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError('')
    try {
      const response = await fetchWithSession(PERSONAL_WORKBENCHES_API,
        {method:'POST',body:fields,signal:controller.signal},username)
      const workbench = await responseJson<PersonalWorkbenchDetail>(response,'创建工作台失败，请重试。')
      if (!controller.signal.aborted) onCreated(workbench.id)
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '创建工作台失败，请重试。')
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return <dialog ref={dialog} className="account-create-dialog" aria-labelledby="create-workbench-title"
    onCancel={event => {event.preventDefault(); cancel()}}>
    <form onSubmit={submit} aria-busy={busy}>
      <header>
        <h2 id="create-workbench-title">创建我的工作台</h2>
        <button className="account-dialog-close" type="button" aria-label="关闭" disabled={busy} onClick={cancel}><X size={19}/></button>
      </header>
      <div className="account-create-field">
        <label htmlFor="workbench-url">GitHub 链接</label>
        <input id="workbench-url" name="url" type="url" maxLength={2048} disabled={busy}
          aria-describedby="workbench-url-hint" placeholder="https://github.com/52CV/CV-Surveys"/>
        <small id="workbench-url-hint">支持公开仓库和仓库内的清单文件。</small>
      </div>
      <div className="account-create-field">
        <label htmlFor="workbench-title">标题</label>
        <input id="workbench-title" name="title" maxLength={120} disabled={busy} placeholder="例如，计算机视觉综述"/>
      </div>
      <div className="account-create-field">
        <label htmlFor="workbench-description">简介</label>
        <textarea id="workbench-description" name="description" rows={2} maxLength={2000} disabled={busy}
          placeholder="简要介绍这份工作台的主题。"/>
      </div>
      <div className="account-create-field">
        <label htmlFor="workbench-instructions">要求</label>
        <div className="account-requirements">
          <textarea id="workbench-instructions" name="instructions" rows={4} maxLength={4000} disabled={busy}
            placeholder="写下你希望重点关注的方向，也可以添加参考文件。"/>
          <div className="account-attachment-tools">
            <input ref={fileInput} type="file" aria-label="要求附件" multiple hidden disabled={busy} onChange={addAttachments}/>
            <button type="button" className="account-action account-action-secondary account-add-attachment" disabled={busy}
              aria-describedby="workbench-attachment-hint" onClick={() => fileInput.current?.click()}>
              <Paperclip size={15} aria-hidden="true"/>添加附件
            </button>
            <small id="workbench-attachment-hint">可添加图片、PDF、Markdown、TXT 等。每个文件最多 8 MiB。</small>
          </div>
          {attachments.length > 0 && <ul className="account-attachment-list" aria-label="已选附件">
            {attachments.map(({id,file}) => <li key={id}>
              <Paperclip size={13} aria-hidden="true"/><span title={file.name}>{file.name}</span>
              <button type="button" aria-label={`移除附件 ${file.name}`} disabled={busy} onClick={() => {
                setAttachments(current => current.filter(item => item.id !== id))
                setAttachmentError('')
              }}><X size={15} aria-hidden="true"/></button>
            </li>)}
          </ul>}
          {attachmentError && <p className="account-error" role="alert">{attachmentError}</p>}
        </div>
      </div>
      {error && <p role="alert" className="account-error">{error}</p>}
      <footer>
        {busy && <p role="status">正在创建工作台…</p>}
        <button className="account-action account-action-secondary" type="button" disabled={busy} onClick={cancel}>取消</button>
        <button className="account-action account-action-primary" type="submit" disabled={busy}>{busy ? '正在创建…' : '创建工作台'}</button>
      </footer>
    </form>
  </dialog>
}
