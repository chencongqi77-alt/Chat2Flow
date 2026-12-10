import {lazy, Suspense, useEffect, useRef, useState, type ReactNode} from 'react'
import {BookOpen, Check, CircleAlert, FileText, Library, Upload} from 'lucide-react'
import readerStyle from './reader-base.css?inline'
import {fetchWithSession,responseJson} from '../api'
import {platformUser} from '../account/session'
import {urlFor,useLocation} from '../explore/data'
import ReaderNavigation from './ReaderNavigation'
import {LibraryDialog,UploadDialog} from './ReaderDialogs'
import {accountUrl,homeLink,message,useReaderJob} from './useReaderJob'
import type {Job} from './types'

const Knowledge=lazy(()=>import('./Exploration'))
const stages:Record<string,string>={queued:'等待解析',download:'获取馆藏 PDF',mineru:'MinerU 解析 PDF',structure:'整理章节与引用',summary:'生成论文总结'}
function stageLabel(job:Job,stage:string) {return stage==='mineru' && job.parser==='local' ? '读取 PDF 文本' : stages[stage]}
function Progress({job}:{job:Job}) {
  const steps=job.paper_id ? ['download','mineru','structure'] : ['mineru','structure']
  const current=steps.indexOf(job.stage || '')
  return <ol className="progress-stages" aria-label="解析阶段">{steps.map((stage,i)=>
    <li key={stage} data-state={i===current?'active':i<current?'done':'pending'}><span className="stage-dot">
      {i<current && <Check/>}</span>{stageLabel(job,stage)}</li>)}</ol>
}
function Landing({title,detail,file,icon=<FileText/>,children}:{
  title:string;detail?:string;file?:string;icon?:ReactNode;children?:ReactNode
}) {
  return <section id="landing" className="landing"><div className="landing-content">
    <div className="landing-symbol">{icon}</div><h1>{title}</h1>
    {file && <p className="status-filename">{file}</p>}{detail && <p className="landing-message">{detail}</p>}{children}
  </div></section>
}

export default function ReaderPage() {
  const url=new URL(useLocation())
  const {read,request,switchJob,reload,resume}=useReaderJob()
  const job=read?.job
  const [dialog,setDialog]=useState<'upload'|'library'|null>(null)
  const [retryError,setRetryError]=useState('')
  const retryRequest=useRef<AbortController>(null)
  const [retrying,setRetrying]=useState(false)
  useEffect(()=>{
    setRetryError('');setRetrying(false)
    const url=request.url
    setDialog(!url.searchParams.has('job') && !url.searchParams.has('surveyId') && url.searchParams.get('upload')==='1' ? 'upload':null)
    return ()=>{retryRequest.current?.abort();retryRequest.current=null}
  },[request])
  async function retry() {
    if (!job || retryRequest.current) return
    const controller=new AbortController()
    retryRequest.current=controller
    setRetrying(true);setRetryError('')
    try {
      const response=await fetchWithSession('/api/jobs/'+encodeURIComponent(job.id)+'/retry',{method:'POST',signal:controller.signal},platformUser())
      const next=await responseJson<Job>(response)
      if (!controller.signal.aborted) resume(next)
    } catch(error) {
      if (!controller.signal.aborted) setRetryError(message(error))
    } finally {
      if (!controller.signal.aborted) {retryRequest.current=null;setRetrying(false)}
    }
  }
  const retryButton=<button className="primary-button" disabled={retrying} onClick={retry}>重试解析</button>
  const reconnect=<button className="secondary-button" onClick={reload}>重新连接</button>
  const actions=<div className="ex-reader-actions">
    {!url.searchParams.has('surveyId') && <div className="brand"><a className="reader-home-link" href={homeLink(url)} title="返回主题图谱" aria-label="返回主题图谱"><strong lang="en">Chat2Flow</strong></a></div>}
    <div className="actions"><button className="plain-button" id="library-button" aria-haspopup="dialog" onClick={()=>setDialog('library')}><Library aria-hidden="true"/><span>综述记录</span></button>
      <button className="primary-button" id="upload-button" aria-haspopup="dialog" onClick={()=>setDialog('upload')}><Upload aria-hidden="true"/><span>上传 PDF</span></button></div>
  </div>
  const file=job?.title || job?.filename
  const notice=retryError || (job?.has_pdf ? read?.error || (job.status==='failed' && !job.has_reader ? job.message || '解析失败' : '') : '')
  function content() {
    if (job?.has_pdf) return <div id="knowledge-workspace"><Suspense fallback={<p role="status">正在打开综述…</p>}>
      <Knowledge key={job.id} job={job}/></Suspense></div>
    if (read?.error) return <Landing title="暂时无法打开工作台" detail={read.error} icon={<CircleAlert/>}>{reconnect}</Landing>
    if (job?.status==='queued' || job?.status==='running') return <Landing title={stageLabel(job,job.stage || '') || '正在解析'} detail={job.message} file={file}><Progress job={job}/></Landing>
    if (job?.has_reader || job?.status==='ready') return <Landing title="缺少原始 PDF" detail="请重新选择原始文件以打开这篇综述。" file={file}>
      <button className="primary-button" onClick={()=>setDialog('upload')}>选择 PDF</button></Landing>
    if (job) return <Landing title="暂时无法打开 PDF" detail={job.message || '尚未取得这篇综述的 PDF。'} icon={<CircleAlert/>} file={file}>{retryButton}</Landing>
    if (read?.empty) return <Landing title="从一篇综述开始" detail="打开馆藏中的研究综述，或上传自己的 PDF。" icon={<BookOpen/>}>
      <a className="primary-button" href={urlFor('/reader.html',{surveyId:'2312.10997',topicId:'rag',from:url.searchParams.get('from')===accountUrl?accountUrl:null})}>阅读 Gao 等人的 RAG 综述</a></Landing>
    return <Landing title="正在打开综述"/>
  }
  return <div className="reader-page">
    <style>{readerStyle}</style>
    <a className="skip" href="#main">跳到正文</a>
    <ReaderNavigation actions={actions}/>
    <main id="main" tabIndex={-1}>{notice && <div id="notice" role="status">{notice}{read?.error ? reconnect : job?.has_pdf && retryButton}</div>}{content()}</main>
    {dialog==='library' && <LibraryDialog dismiss={()=>setDialog(null)} current={job?.id} open={id=>{setDialog(null);switchJob(id)}}/>}
    {dialog==='upload' && <UploadDialog dismiss={()=>setDialog(null)} open={job=>{setDialog(null);switchJob(job.id,job)}}/>}
  </div>
}
