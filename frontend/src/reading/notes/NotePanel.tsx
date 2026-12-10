import {useCallback,useEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import type {Editor,JSONContent} from '@tiptap/core'
import {Bold,Check,ChevronDown,Copy,Download,Ellipsis,Italic,Link2,List,Redo2,Trash2,Undo2} from 'lucide-react'
import {getJson} from '../../api'
import {platformUser} from '../../account/session'
import type {Job,Section} from '../types'
import type {PdfSelection} from '../../chat/readingPrompts'
import {blank,clipsOf,crop,heading,indexPath,linksOf,loadNote,noteUrl,paragraph,saveNote,titleFor,
  type Body,type Clip,type Color,type Mode,type NoteEntry,type NoteItem,type PdfHost,type Snapshot} from './notebook'
import {makeEditor,insertClip,findClip} from './editor'
import PdfMarks,{Palette} from './PdfMarks'
import './notes.css'

type Props={host:PdfHost;job:Job;sections:Section[];active:boolean;shown:boolean;cropMode:boolean;
  entry?:NoteEntry|null;onEntry?:(entry:NoteEntry,ok:boolean)=>void;
  onSavedAnswers:(keys:string[])=>void;
  onAsk:(quote:PdfSelection)=>void;onLocate:(page:number,block?:number)=>void;
  marksVisible:boolean;showMarks:()=>void;
  stopCrop:()=>void;openNotes:(focus:boolean)=>void;openPdf:()=>void}
type Popup={x:number;y:number;type:'format'|'options'|'export'|'insert'|'clip'|'wiki'|'links'|'ink';clip?:Clip;term?:string;from?:number;to?:number}
const modes={cursor:'跟随光标',chapter:'跟随章节',end:'追加到末尾'}

export default function Notebook(props:Props){
  const {job,host,active,shown,cropMode,stopCrop}=props
  const title=job.title||job.filename||'阅读笔记'
  const mount=useRef<HTMLDivElement>(null),ed=useRef<Editor|null>(null)
  const session=useRef<Snapshot|null>(null)
  const [clips,setClips]=useState<Clip[]>([])
  const highlights=useRef<Clip[]>([])
  const preview=useRef<HTMLDialogElement>(null)
  const [source,setSource]=useState('')
  const [status,setStatus]=useState('载入中…'),[failed,setFailed]=useState(false)
  const [retry,setRetry]=useState(0)
  const [flash,setFlash]=useState('')
  const [mode,setMode]=useState<Mode>('cursor'),modeRef=useRef<Mode>('cursor')
  const [popup,setPopup]=useState<Popup>()
  const [items,setItems]=useState<NoteItem[]>([])
  const [message,setMessage]=useState('')
  const [format,setFormat]=useState('正文')
  const [busy,setBusy]=useState(false)
  const timer=useRef<number>(0),flashTimer=useRef<number>(0)
  const current=useRef(props)
  const [readyEditor,setReadyEditor]=useState<Editor|null>(null)
  const inserted=useRef<NoteEntry|null>(null)
  const schedule=useRef<()=>void>(()=>{})
  const resolveConflict=useRef<()=>void>(()=>{})
  const saveNow=useRef<()=>Promise<boolean>>(async()=>false)
  useEffect(()=>{current.current=props})
  const notify=useCallback((s:string)=>{
    clearTimeout(timer.current);setMessage(s);timer.current=window.setTimeout(()=>setMessage(''),3900)
  },[])
  const reveal=useCallback((id:string)=>{
    current.current.openNotes(true)
    requestAnimationFrame(()=>{
      const el=[...mount.current?.querySelectorAll<HTMLElement>('figure')??[]].find(n=>n.dataset.id===id)
      el?.scrollIntoView({block:'center',behavior:'smooth'})
      el?.animate([{outline:'2px solid var(--ink)'},{outline:'2px solid transparent'}],{duration:1400})
    })
  },[])
  function locate(a:Clip,i:number){
    current.current.openPdf()
    const {page,boxes:[rect]}=a.parts[i]
    requestAnimationFrame(()=>{
      host.viewer.forDocument(host.id).get('stage').reveal(page-1,{rect,zoom:'keep',align:{x:'center',y:'center'},behavior:'instant'})
      setFlash(a.id);clearTimeout(flashTimer.current);flashTimer.current=window.setTimeout(()=>setFlash(''),1700)
    })
  }
  const all=useRef<NoteItem[]>([])
  const wiki=useCallback(async(target:string)=>{
    const [name,anchor]=target.split('#')
    const found=all.current.find(v=>v.title===name)
    if(!found&&name){notify('已保留双链，可在 Obsidian 中关联同名笔记');return}
    if(found&&found.job!==job.id){
      if(await saveNow.current())location.assign(noteUrl(found.job,anchor))
      return
    }
    if(anchor?.startsWith('^'))reveal(anchor.slice(1))
    else if(anchor)[...mount.current?.querySelectorAll('h1,h2,h3')??[]].find(n=>n.textContent===anchor)?.scrollIntoView()
    else mount.current?.scrollIntoView({block:'start'})
  },[job.id,reveal,notify])

  useEffect(()=>{
    const user=platformUser(),controller=new AbortController()
    const {signal}=controller
    let debounce=0,dirty=false,writing:Promise<boolean>|undefined,editor:Editor|undefined,conflict=false
    const backup='chat2flow.note-draft.'+user+'.'+job.id
    function reportSaved(doc?:JSONContent){
      const keys=doc?.content?.flatMap(n=>n.type==='heading'&&typeof n.attrs?.answerId==='string'?[n.attrs.answerId]:[])??[]
      current.current.onSavedAnswers(keys)
    }
    const stash=()=>{
      if(!session.current||!editor)return
      try{sessionStorage.setItem(backup,JSON.stringify({...session.current,body:{doc:editor.getJSON(),mode:modeRef.current,highlights:highlights.current}}))}catch{/* The editor still offers a file download. */}
    }
    async function flush():Promise<boolean>{
      clearTimeout(debounce)
      if(writing)return writing
      if(conflict)return false
      if(!dirty||!editor||!session.current)return true
      const saved=session.current
      const run=async()=>{
        while(dirty){
          dirty=false
          const body={doc:editor!.getJSON(),mode:modeRef.current,highlights:highlights.current}
          try{
            const result=await saveNote(job.id,saved,body,title,user)
            saved.revision=result.revision;saved.body=body
            if(!signal.aborted&&!dirty){
              try{sessionStorage.removeItem(backup)}catch{}
              reportSaved(body.doc)
              setStatus('已保存');setFailed(false)
            }
          }catch(err){
            dirty=true;conflict=(err as {status?:number}).status===409
            if(!signal.aborted){setFailed(true);setStatus(conflict?'版本冲突':'保存失败，重试');notify(err instanceof Error?err.message:'笔记未保存，请导出备份');stash()}
            return false
          }
        }
        return true
      }
      writing=run().finally(()=>{writing=undefined})
      return writing
    }
    saveNow.current=flush
    resolveConflict.current=()=>{
      if(conflict){
        if(window.confirm('放弃此窗口的草稿并载入最新笔记？如需保留，请先导出。')){
          try{sessionStorage.removeItem(backup)}catch{/* Storage may be disabled. */}
          dirty=false;setRetry(n=>n+1)
        }
      }else void flush()
    }
    schedule.current=()=>{
      dirty=true
      if(conflict){stash();setStatus('版本冲突');return}
      setStatus('保存中…');clearTimeout(debounce)
      debounce=window.setTimeout(()=>void flush(),450)
    }
    const unload=(e:BeforeUnloadEvent)=>{if(writing||dirty){stash();e.preventDefault();e.returnValue=true}}
    window.addEventListener('beforeunload',unload)
    function state(e:Editor){
      const level=e.getAttributes('heading').level
      setFormat(level?'标题 '+level:'正文')
    }
    function update(e:Editor){
      setClips(clipsOf(e.getJSON()));schedule.current();state(e)
      const p=e.state.selection.$from
      const m=p.parent.textBetween(0,p.parentOffset,'',' ').match(/\[\[([^\[\]\n]{0,100})$/)
      if(e.isFocused&&m&&!e.view.composing){
        const r=e.view.coordsAtPos(p.pos)
        setPopup({x:r.left,y:r.bottom,type:'wiki',from:p.pos-m[0].length,to:p.pos,term:m[1]})
      }else setPopup(v=>v?.type==='wiki'?undefined:v)
    }
    getJson<NoteItem[]>(indexPath,signal).then(list=>{if(!signal.aborted){all.current=list;setItems(list)}}).catch(()=>{})
    loadNote(job.id,signal).then(snapshot=>{
      if(signal.aborted||!mount.current)return
      session.current=snapshot
      reportSaved(snapshot.body?.doc)
      let body=snapshot.body??blank(title)
      let recovered=false
      try{
        const draft=JSON.parse(sessionStorage.getItem(backup)||'null') as Snapshot|null
        if(draft?.body&&draft.documentVersion===snapshot.documentVersion){
          body=draft.body;recovered=true
          conflict=draft.revision!==snapshot.revision
          if(conflict)session.current=draft
        }
      }catch{}
      setMode(body.mode);modeRef.current=body.mode
      highlights.current=body.highlights??[]
      editor=makeEditor(mount.current,body.doc,host,{onUpdate:update,state,goto:locate,wiki,
        source:(page,block)=>current.current.onLocate(page,block),
        edit:(clip,r)=>setPopup({type:'clip',clip,x:r.right-186,y:r.bottom})})
      ed.current=editor;setReadyEditor(editor);setClips(clipsOf(body.doc));setFailed(false)
      setStatus(snapshot.revision?'已保存':'自动保存')
      if(recovered){
        setFailed(conflict)
        notify(conflict?'已保留冲突草稿，请先导出，再载入最新笔记':'已恢复此窗口的未保存草稿')
        schedule.current()
      }
      const anchor=new URL(location.href).searchParams.get('block')
      if(anchor)void wiki('#'+anchor)
    }).catch(e=>{if(!signal.aborted){setStatus('读取失败，重试');setFailed(true);notify(e.message)}})
    return ()=>{
      controller.abort();clearTimeout(debounce);clearTimeout(timer.current);clearTimeout(flashTimer.current)
      window.removeEventListener('beforeunload',unload)
      if(dirty||writing){stash();void flush()}
      editor?.destroy();ed.current=null
    }
  },[job.id,title,host,notify,reveal,retry,wiki])

  useEffect(()=>{
    const e=readyEditor,item=props.entry
    if(!item||inserted.current===item)return
    if(!e||e.isDestroyed||e!==ed.current){
      if(failed)props.onEntry?.(item,false)
      return
    }
    // Keep the same editor and revision even if a previous write failed. A
    // retry flushes the existing answer instead of appending a second copy.
    const answer='blocks' in item
    const blocks=answer?item.blocks:[heading(item.title),paragraph(item.text),paragraph('原文 · 第 '+item.sourcePage+' 页')]
    const f=answer?undefined:item.figure
    if(f?.box){
      const size=host.viewer.documents.getPage(f.page-1,host.id)?.size
      if(size){
        const [l,t,r,b]=f.box
        blocks.push({type:'excerpt',attrs:{id:'ar-'+crypto.getRandomValues(new Uint32Array(2)).join('-'),area:true,color:'yellow',
          text:f.caption,parts:[{page:f.page,boxes:[{x:l*size.width/1000,y:t*size.height/1000,width:(r-l)*size.width/1000,height:(b-t)*size.height/1000}]}]}})
      }
    }
    if(f)blocks.push(paragraph((f.kind==='table'?'表 ':'图 ')+f.number+' · 第 '+f.page+' 页　'+f.caption))
    inserted.current=item
    const present=answer&&e.state.doc.content.content.some(n=>n.attrs.answerId===item.key)
    if(present||e.commands.insertContentAt(e.state.doc.content.size,blocks,{updateSelection:!answer})){
      void saveNow.current().then(ok=>props.onEntry?.(item,ok))
    }else props.onEntry?.(item,false)
  },[readyEditor,props.entry,props.onEntry,host,failed])

  useEffect(()=>{
    if(!popup)return
    const outside=(e:PointerEvent)=>{if(!(e.target as HTMLElement).closest('.note-menu'))setPopup(undefined)}
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')setPopup(undefined)}
    document.addEventListener('pointerdown',outside,true);document.addEventListener('keydown',escape)
    return ()=>{document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',escape)}
  },[popup])
  useEffect(()=>{if(!shown)setPopup(undefined)},[shown])
  function insert(a:Clip,comment:boolean){
    if(!ed.current){notify('笔记尚未就绪，请稍后重试');return}
    insertClip(ed.current,a,comment,modeRef.current,props.sections)
    props.openNotes(comment);props.showMarks()
    requestAnimationFrame(()=>{
      const nodes=mount.current?.querySelectorAll<HTMLElement>('figure')??[]
      for(const node of nodes)if(node.dataset.id===a.id)node.scrollIntoView({block:'center'})
      if(comment)ed.current?.commands.focus()
    })
    if(innerWidth<=860&&!comment)notify('已摘录到笔记')
  }
  function menu(type:Popup['type'],el:HTMLElement){
    const r=el.getBoundingClientRect();setPopup({type,x:Math.min(r.left,innerWidth-211),y:r.bottom})
  }
  function recolor(color:Color){
    const e=ed.current,a=popup?.clip
    if(!e||!a)return
    const p=findClip(e,a.id)
    if(p!=null)e.view.dispatch(e.state.tr.setNodeMarkup(p,undefined,{...a,color}))
    setPopup(undefined)
  }
  function template(outline:boolean){
    const keys=outline?props.sections.filter(s=>s.level===1).map(s=>s.title):['研究问题','核心方法','实验与结论','我的思考']
    if(!keys.length){notify('这篇论文暂时没有目录');return}
    const e=ed.current
    if(!e)return
    e.commands.insertContentAt(e.state.doc.content.size,keys.flatMap(t=>[heading(t),paragraph()]))
    if(outline){setMode('chapter');modeRef.current='chapter'}
    notify('模板已追加到正文末尾')
  }
  function ink(next:Clip[]){
    if(!ed.current){notify('笔记尚未就绪，请稍后重试');return}
    highlights.current=next
    props.showMarks();setPopup(undefined);setClips(clipsOf(ed.current.getJSON()));schedule.current()
  }
  async function viewMarkdown(){
    try{
      const {markdown,pdfFileName}=await import('./files')
      if(!ed.current||!session.current)return
      const doc=ed.current.getJSON()
      const images=new Map(clipsOf(doc).filter(a=>a.area).map(a=>[a.id,a.id+'.png']))
      const text=markdown({...session.current,body:{doc,mode}},pdfFileName(job.id,titleFor(doc,title)),true,images)
      setSource(text.replace(/<!--\/?c2f[^>]*-->\n?/g,'').replace(/\n{3,}/g,'\n\n'))
      preview.current?.showModal()
    }catch{notify('无法生成 Markdown 预览，请重试')}
  }
  async function download(packed:boolean){
    if(!session.current||!ed.current)return
    setBusy(true)
    try{
      const {exportNotebook}=await import('./files')
      if(ed.current&&session.current)await exportNotebook(job.id,{...session.current,body:{doc:ed.current.getJSON(),mode}},title,packed,a=>crop(host,a))
    }catch(err){notify(err instanceof Error?err.message:'导出失败')}finally{setBusy(false)}
  }
  const editor=ed.current
  function option(text:string,call:()=>void,key=text){return <button type="button" key={key} onClick={()=>{setPopup(undefined);call()}}>{text}</button>}
  function options(m:Popup){
    const e=ed.current
    if(!e)return
    switch(m.type){
      case 'format':return <>{[0,1,2,3].map(i=>option(i?'标题 '+i:'正文',()=>i?e.chain().focus().setHeading({level:i as 1|2|3}).run():e.chain().focus().setParagraph().run()))}
        {option('引用',()=>e.chain().focus().toggleBlockquote().run())}</>
      case 'export':return <>{option('Obsidian 压缩包',()=>download(true))}{option('Markdown 文件',()=>download(false))}</>
      case 'insert':return (Object.keys(modes) as Mode[]).map(k=>option(modes[k],()=>{setMode(k);modeRef.current=k;schedule.current()}))
      case 'ink':{
        const a=m.clip!,remaining=highlights.current.filter(c=>c.id!==a.id)
        return <><Palette value={a.color} label="修改原文高亮颜色" onChoose={color=>ink([...remaining,{...a,color}])}/>
          {option('转为摘录',()=>{ink(remaining);insert(a,false)})}{option('移除高亮',()=>ink(remaining))}</>
      }
      case 'clip':{
        const a=m.clip!
        return <><Palette value={a.color} onChoose={recolor} label="修改摘录颜色"/>
          <button onClick={()=>{setPopup(undefined);navigator.clipboard.writeText('[['+titleFor(e.getJSON(),title)+'#^'+a.id+']]').then(()=>notify('块链接已复制')).catch(()=>notify('浏览器未允许复制'))}}><Copy size={14}/>复制块链接</button>
          <button onClick={()=>{const position=findClip(e,a.id);if(position!==undefined)e.commands.deleteRange({from:position,to:position+1});setPopup(undefined);notify('已移除摘录，可撤销')}}><Trash2 size={14}/>删除摘录</button></>
      }
      case 'options':return <>{option('追加论文目录',()=>template(true))}{option('追加精读模板',()=>template(false))}{option('关联笔记',()=>setPopup({...m,type:'links'}))}
        {option('查看 Markdown 源码',viewMarkdown)}</>
      case 'links':{
        const out=linksOf(e.getJSON()),name=titleFor(e.getJSON(),title)
        const incoming=items.filter(n=>n.job!==job.id&&JSON.parse(n.outgoing).some((s:string)=>s.split('#')[0]===name))
        return <>{incoming.map(i=>option('引用此笔记 · '+i.title,()=>wiki(i.title),i.job))}{out.map(t=>option('链接到 · '+t,()=>wiki(t)))}{!incoming.length&&!out.length&&<small>输入 [[笔记名]] 建立关联</small>}</>
      }
      case 'wiki':{
        const term=m.term?.trim()||''
        const results=items.filter(n=>n.job!==job.id&&n.title.toLowerCase().includes(term.toLowerCase())).slice(0,6)
        const pick=(t:string)=>e.chain().focus().insertContentAt({from:m.from!,to:m.to!},{type:'text',text:'[['+t+']]'}).run()
        return <>{results.map(n=>option(n.title,()=>pick(n.title),n.job))}{term?option('链接到「'+term+'」',()=>pick(term)):!results.length&&<small>输入笔记名，以 ]] 结束</small>}</>
      }
    }
  }
  return <>
    <PdfMarks host={host} active={active} visible={props.marksVisible} crop={cropMode} stopCrop={stopCrop} clips={clips} error={notify} insert={insert} reveal={reveal} flash={flash}
      onAsk={props.onAsk} highlights={highlights.current} highlight={a=>ink([...highlights.current,a])}
      manage={(clip,r)=>setPopup({type:'ink',x:r.right-185,y:r.bottom,clip})}/>
    <div className="note-panel">
      <div className="note-tools" onMouseDown={e=>e.preventDefault()}>
        <button onClick={e=>menu('format',e.currentTarget)}>{format}<ChevronDown size={12}/></button>
        <button title="粗体" onClick={()=>editor?.chain().focus().toggleBold().run()}><Bold/></button>
        <button title="斜体" onClick={()=>editor?.chain().focus().toggleItalic().run()}><Italic/></button>
        <button title="列表" onClick={()=>editor?.chain().focus().toggleBulletList().run()}><List/></button>
        <button title="插入双链" onClick={()=>editor?.chain().focus().insertContent('[[').run()}><Link2/></button>
        <span/>
        <button title="撤销" onClick={()=>editor?.chain().focus().undo().run()}><Undo2/></button>
        <button title="重做" onClick={()=>editor?.chain().focus().redo().run()}><Redo2/></button>
        <button title="导出笔记" disabled={busy||!editor} onClick={e=>menu('export',e.currentTarget)}><Download/></button>
        <button title="笔记选项" onClick={e=>menu('options',e.currentTarget)}><Ellipsis/></button>
      </div>
      <div className="note-text" ref={mount}/>
      <div className="note-footer"><button onClick={e=>menu('insert',e.currentTarget)}>{modes[mode]}<ChevronDown size={12}/></button>
        {clips.length>0&&<span>{clips.length} 条摘录</span>}
        <button className={failed?'failed':''} disabled={!failed} onClick={()=>ed.current?resolveConflict.current():setRetry(n=>n+1)}>{status==='已保存'&&<Check size={13}/>}{busy?'正在导出…':status}</button></div>
    </div>
    <dialog className="note-source" ref={preview} aria-label="Markdown 源码"><form method="dialog">
      <strong>Markdown 源码</strong><button>关闭</button></form><pre>{source}</pre></dialog>
    {popup&&(shown||popup.type==='ink')&&createPortal(<div className="note-menu" role="group" aria-label="笔记操作" onMouseDown={e=>e.preventDefault()}
      style={{left:Math.max(6,Math.min(popup.x,innerWidth-225)),top:Math.max(6,Math.min(popup.y+6,innerHeight-(popup.type==='insert'?128:240)))}}>{options(popup)}</div>,document.body)}
    {message&&createPortal(<div role="status" className="note-toast">{message}</div>,document.body)}
  </>
}
