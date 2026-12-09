import {useEffect, useRef, useState, type ReactNode} from 'react'
import {ArrowRight, Check, FileText, X} from 'lucide-react'
import {fetchWithSession, responseJson} from '../api'
import {platformUser} from '../account/session'
import {useApi} from '../useApi'
import {message} from './useReaderJob'
import type {Job} from './types'

function Dialog({id,title,dismiss,busy=false,children}:{
  id:string;title:string;dismiss:()=>void;busy?:boolean;children:ReactNode
}) {
  const element=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const dialog=element.current!
    dialog.showModal()
    return ()=>dialog.close()
  },[])
  return <dialog id={id+'-dialog'} aria-labelledby={id+'-heading'} ref={element}
    onCancel={e=>{e.preventDefault();if (!busy) dismiss()}}>
    <div className="dialog-head"><h2 id={id+'-heading'}>{title}</h2>
      <button type="button" className="icon-button" onClick={dismiss} disabled={busy} aria-label="关闭"><X/></button></div>
    {children}
  </dialog>
}

export function UploadDialog({dismiss,open}:{dismiss:()=>void;open:(job:Job)=>void}) {
  const [file,selectFile]=useState<File>()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [dragging,drag]=useState(false)
  const input=useRef<HTMLInputElement>(null)
  const request=useRef<AbortController>(null)
  useEffect(()=>()=>request.current?.abort(),[])
  function select(files:FileList|null) {
    const candidate=files?.[0]
    let reason=''
    if ((files?.length ?? 0)>1) reason='一次请选择一篇综述。'
    else if (candidate && !candidate.name.toLowerCase().endsWith('.pdf') && candidate.type!=='application/pdf') reason='请选择 PDF 文件。'
    else if (candidate && (!candidate.size || candidate.size>200*1024*1024)) reason='请选择大于 0 字节且不超过 200 MiB 的 PDF。'
    selectFile(reason ? undefined : candidate)
    setError(reason)
  }
  async function upload() {
    if (!file || request.current) return
    const controller=new AbortController()
    request.current=controller
    setBusy(true); setError('')
    try {
      const response=await fetchWithSession('/api/jobs?filename='+encodeURIComponent(file.name),
        {method:'POST',signal:controller.signal,headers:{'Content-Type':'application/pdf'},body:file},platformUser())
      const job=await responseJson<Job>(response)
      if (!controller.signal.aborted) open(job)
    } catch (error) {
      if (!controller.signal.aborted) setError(message(error))
    } finally {
      request.current=null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return <Dialog id="upload" title="上传综述" dismiss={dismiss} busy={busy}>
    <p className="dialog-hint">选择一篇综述 PDF。在线模式会将 PDF 发送至 MinerU 解析。</p>
    <button id="file-drop" type="button" className={'file-drop'+(dragging?' dragging':'')} disabled={busy}
      onClick={()=>input.current?.click()} onDragOver={e=>{e.preventDefault();drag(true)}} onDragLeave={()=>drag(false)}
      onDrop={e=>{e.preventDefault();drag(false);if (!busy) select(e.dataTransfer.files)}}>
      <span className="file-drop-icon"><FileText/></span><strong id="file-name">{file?.name || '选择或拖入 PDF'}</strong>
      <span id="file-detail">{file ? (file.size/1024/1024).toFixed(2)+' MiB · 点击更换文件' : '最多 200 页，单个文件不超过 200 MiB'}</span>
    </button>
    <input id="file-input" ref={input} type="file" accept="application/pdf,.pdf" hidden onChange={e=>select(e.target.files)}/>
    {error && <p id="upload-error" className="form-error" role="alert">{error}</p>}
    <div className="dialog-actions"><button className="secondary-button" onClick={dismiss} disabled={busy}>取消</button>
      <button id="upload-submit" className="primary-button" onClick={upload} disabled={!file || busy}>
        {busy ? '正在上传…' : <>上传并解析<ArrowRight/></>}</button></div>
  </Dialog>
}

const labels:Record<string,string>={queued:'等待解析',running:'解析中',ready:'可阅读',failed:'解析失败'}
export function LibraryDialog({dismiss,current,open}:{dismiss:()=>void;current?:string;open:(id:string)=>void}) {
  const {data,error,retry}=useApi<{jobs:Job[]}>('/api/jobs')
  return <Dialog id="library" title="综述记录" dismiss={dismiss}>
    <div id="library-list" className="library-list" aria-live="polite">
      {error ? <><p className="library-empty">{error}</p><button onClick={retry}>重新读取</button></> :
        !data || !data.jobs.length ? <p className="library-empty">{data ? '暂无综述记录。':'正在读取记录…'}</p> :
        data.jobs.map(job=><button className="library-item" key={job.id} aria-current={job.id===current || undefined} onClick={()=>open(job.id)}>
          <FileText/><span className="library-info"><strong>{job.title || job.filename}</strong>
            <small>{[job.title ? job.filename : '',labels[job.status]].filter(Boolean).join(' · ')}</small></span>
          {job.id===current && <Check/>}</button>)}
    </div>
  </Dialog>
}
