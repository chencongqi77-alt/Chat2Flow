import {useEffect, useRef, useState, type FormEvent} from 'react'
import {Download, FileArchive, NotebookPen, Upload, X} from 'lucide-react'
import {loadNote, noteUrl, saveNote, type NoteItem} from '../reading/notes/notebook'
import {CardMenu} from './ManageRecent'
import {platformUser} from './session'

export function NoteCard({item,date}:{item:NoteItem; date:string}) {
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  async function download(packed:boolean) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const {exportNotebook} = await import('../reading/notes/files')
      const snapshot = await loadNote(item.job)
      if (snapshot.documentVersion !== item.version) throw new Error('原文版本已变化，无法导出对应的 PDF。')
      await exportNotebook(item.job,snapshot,item.title,packed)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '下载失败，请重试。')
    } finally {
      setBusy(false)
    }
  }
  return <li className="account-recent-item">
    <a href={noteUrl(item.job)} className="account-recent-card" data-kind="note">
      <span className="account-recent-icon"><NotebookPen size={21} aria-hidden="true"/></span>
      <h3 title={item.title}>{item.title}</h3>
      <p aria-live="polite">{busy ? '正在导出…' : date+' · 阅读笔记'}</p>
    </a>
    <CardMenu menuId={'note-'+item.job+'-'+item.version} label={'导出 '+item.title}>
      <button type="button" disabled={busy} onClick={() => download(false)}><Download size={15}/>下载 Markdown</button>
      <button type="button" disabled={busy} onClick={() => download(true)}><FileArchive size={15}/>Obsidian 压缩包</button>
    </CardMenu>
    {error && <p className="account-error" role="alert">{error}</p>}
  </li>
}

type Props = {readings:{jobId:string; title:string}[]; notes:NoteItem[]; onDone:()=>void}

export function ImportNotes({readings,notes,onDone}:Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [result,setResult] = useState('')
  const targets = new Map(notes.map(n => [n.job,n.title]))
  for (const item of readings) targets.set(item.jobId,item.title)
  const user = platformUser()
  useEffect(() => {
    if (!result) return
    const timer = setTimeout(() => setResult(''),4500)
    return () => clearTimeout(timer)
  },[result])
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const file = data.get('file'), job = String(data.get('job') || '')
    if (busy || !job || !(file instanceof File)) return
    setBusy(true)
    setError('')
    try {
      const {importNotebook} = await import('../reading/notes/files')
      const snapshot = await loadNote(job)
      const body = await importNotebook(file,snapshot)
      await saveNote(job,snapshot,body,targets.get(job)!,user)
      form.reset()
      dialog.current?.close()
      setResult(snapshot.body ? '已追加到原笔记' : '已导入笔记')
      onDone()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '导入失败，请检查文件。')
    } finally {
      setBusy(false)
    }
  }
  return <>
    {result && <span role="status" className="account-import-hint">{result}</span>}
    <button className="account-action account-action-secondary" type="button" onClick={() => {
      setError(''); dialog.current?.showModal()
    }}><Upload size={17}/>导入笔记</button>
    <dialog ref={dialog} className="account-create-dialog account-manage-dialog" aria-labelledby="note-import-title"
      onCancel={e => {if (busy) e.preventDefault()}}>
      <form onSubmit={submit} aria-busy={busy}>
        <header>
          <h2 id="note-import-title">导入笔记</h2>
          <button className="account-dialog-close" type="button" aria-label="关闭" onClick={() => dialog.current?.close()} disabled={busy}><X size={19}/></button>
        </header>
        {targets.size ? <>
          <div className="account-create-field">
            <label htmlFor="note-job">关联原文</label>
            <select id="note-job" name="job" disabled={busy} required defaultValue={targets.size===1 ? [...targets.keys()][0] : ''}>
              <option value="" disabled>选择一篇精读过的 PDF</option>
              {[...targets].map(([id,title]) => <option key={id} value={id}>{title}</option>)}
            </select>
          </div>
          <div className="account-create-field">
            <label htmlFor="note-file">Markdown 文件或单篇笔记压缩包</label>
            <input type="file" name="file" id="note-file" required accept=".md,.markdown,.zip" disabled={busy}/>
          </div>
          <p className="account-import-hint">内容会追加到已有笔记末尾。导入 Chat2Flow 的摘录时，请选择同一份 PDF 以恢复高亮和区域。</p>
        </> : <p className="account-import-hint">请先打开一篇 PDF，再导入与它关联的笔记。</p>}
        {error && <p role="alert" className="account-error">{error}</p>}
        <footer>
          <button type="button" className="account-action account-action-secondary" onClick={() => dialog.current?.close()} disabled={busy}>取消</button>
          {targets.size ? <button type="submit" className="account-action account-action-primary" disabled={busy}>{busy ? '正在导入…' : '导入'}</button>
            : <a href="/reader.html?upload=1" className="account-action account-action-primary">精读综述</a>}
        </footer>
      </form>
    </dialog>
  </>
}
