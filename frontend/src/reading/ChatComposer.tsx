import {useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent, type RefObject} from 'react'
import {ArrowUp, AtSign, BookOpen, ChevronLeft, FileChartColumnIncreasing, ImagePlus, Plus, X} from 'lucide-react'
import {chatLimits, imageTypes, type ChatDraft, type ChatImageDraft} from './chatApi'
import type {Section} from './types'

const emptyDraft:ChatDraft = {text:'', sectionIds:[], skill:null, images:[]}
type Popover = 'add'|'sections'|null
type Mention = {start:number; end:number; query:string}
type Props = {
  sections:Section[]; ready:boolean; blocked:boolean; waiting:boolean; error:string
  promptRef:RefObject<HTMLTextAreaElement|null>
  onSend:(draft:ChatDraft)=>Promise<boolean>
  onReport:(topic:string)=>void
}

function readPicture(file:File):Promise<ChatImageDraft> {
  return new Promise((resolve,reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const url = String(reader.result)
      const safeName = file.name.replace(/[\\/\u0000-\u001f\u007f-\u009f]/g, '_').trim()
      const name = (safeName || '截图').slice(0,160).replace(/[\ud800-\udbff]$/, '')
      resolve({name, mimeType:file.type, data:url.slice(url.indexOf(',') + 1)})
    }
    reader.onerror = () => reject(new Error('图片无法读取，请重新选择。'))
    reader.readAsDataURL(file)
  })
}

function mentionAt(value:string, caret:number):Mention|null {
  const match = /[@＠]([^@＠\n]{0,64})$/.exec(value.slice(0,caret))
  return match ? {start:match.index,end:caret,query:match[1]} : null
}

export default function ChatComposer({sections,ready,blocked,waiting,error,promptRef,onSend,onReport}:Props) {
  const [draft,setDraft] = useState(emptyDraft)
  const [popup,setPopup] = useState<Popover>(null)
  const [query,setQuery] = useState('')
  const [mention,setMention] = useState<Mention|null>(null)
  const [loadError,setLoadError] = useState('')
  const [reading,setReading] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const chapterSearch = useRef<HTMLInputElement>(null)
  const endCaret = useRef<number|null>(null)
  const mentioned = popup === 'sections' && mention !== null
  const search = (mentioned ? mention.query : query).trim().toLowerCase()
  const results = sections.filter(section => section.title && section.title.toLowerCase().includes(search))
  const canSend = ready && !blocked && !reading &&
    Boolean(draft.text.trim() || draft.images.length || draft.sectionIds.length)

  useEffect(() => {
    if (!popup) return
    function dismiss(event:PointerEvent) {
      if (event.target instanceof Node && !form.current?.contains(event.target)) setPopup(null)
    }
    document.addEventListener('pointerdown',dismiss)
    return () => document.removeEventListener('pointerdown',dismiss)
  }, [popup])

  useEffect(() => {
    if (popup === 'sections' && !mentioned) chapterSearch.current?.focus()
  }, [popup,mentioned])

  useEffect(() => {
    if (endCaret.current === null) return
    promptRef.current?.focus()
    promptRef.current?.setSelectionRange(endCaret.current,endCaret.current)
    endCaret.current = null
  }, [draft,promptRef])

  function showSections() {
    setMention(null)
    setQuery('')
    setPopup('sections')
  }

  function updateText(event:ChangeEvent<HTMLTextAreaElement>) {
    const {value,selectionStart} = event.target
    setDraft(current => ({...current,text:value}))
    const next = mentionAt(value,selectionStart)
    setMention(next)
    if (next || mentioned) setPopup(next ? 'sections' : null)
  }

  function pickSection(section:Section) {
    if (draft.sectionIds.includes(section.id) || draft.sectionIds.length >= chatLimits.sections) return
    const text = mention ? draft.text.slice(0,mention.start) + draft.text.slice(mention.end) : draft.text
    endCaret.current = mention?.start ?? promptRef.current?.selectionStart ?? text.length
    setDraft({...draft,text,sectionIds:[...draft.sectionIds,section.id]})
    setMention(null)
    setPopup(null)
  }

  async function addPictures(files:File[]) {
    setPopup(null)
    setLoadError('')
    if (!files.length || reading || blocked) return
    if (files.length + draft.images.length > chatLimits.images) {
      setLoadError('每条消息最多可添加两张图片。')
      return
    }
    if (files.some(file => !imageTypes.includes(file.type) || !file.size || file.size > chatLimits.imageBytes)) {
      setLoadError('请选择 2 MB 以内的 PNG 或 JPEG 图片。')
      return
    }
    setReading(true)
    try {
      const images = await Promise.all(files.map(readPicture))
      setDraft(current => ({...current,images:[...current.images,...images]}))
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '图片无法读取。')
    } finally { setReading(false) }
  }

  function handleKeys(event:KeyboardEvent<HTMLFormElement>) {
    if (event.key === 'Escape' && popup) {
      event.preventDefault()
      setPopup(null)
      if (mentioned) promptRef.current?.focus()
      else addButton.current?.focus()
    }
    if (event.target !== promptRef.current || event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' && popup === 'sections') {
      const first = form.current?.querySelector<HTMLButtonElement>('.chat-sections button:not([disabled])')
      if (first) {
        event.preventDefault()
        first.focus()
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault()
      if (mentioned && results.length === 1) pickSection(results[0])
      else if (!popup && canSend) form.current?.requestSubmit()
    }
  }

  return <form className="chat-composer" ref={form} aria-label="撰写消息" onKeyDown={handleKeys} onSubmit={async event => {
    event.preventDefault()
    if (!canSend) return
    setPopup(null)
    setMention(null)
    setLoadError('')
    if (await onSend(draft)) setDraft(emptyDraft)
  }}>
    {popup && <div className="chat-popover" id="chat-add-content">
      {popup === 'add' ? <div className="chat-add-actions">
        <button type="button" onClick={showSections}><AtSign aria-hidden="true"/>引用章节</button>
        <button type="button" onClick={() => {
          setPopup(null)
          onReport(draft.text.trim())
        }}><FileChartColumnIncreasing aria-hidden="true"/>生成报告</button>
      </div> : <>
        {mentioned ? <p className="chat-chapter-caption">引用章节</p> : <div className="chat-chapter-search">
          <button type="button" aria-label="返回添加内容" onClick={() => {setPopup('add'); addButton.current?.focus()}}><ChevronLeft size={17}/></button>
          <input ref={chapterSearch} type="search" aria-label="搜索章节" placeholder="搜索章节"
            value={query} onChange={event => setQuery(event.target.value)}/>
        </div>}
        <ul className="chat-sections" aria-label="可引用章节">
          {results.map(section => <li key={section.id}><button type="button"
            disabled={draft.sectionIds.includes(section.id) || draft.sectionIds.length >= chatLimits.sections}
            onClick={() => pickSection(section)}>
            <BookOpen size={14} aria-hidden="true"/><span>{section.title}</span>{section.page && <small>第 {section.page} 页</small>}
          </button></li>)}
          {!results.length && <li className="chat-chapter-caption">{ready ? '没有匹配章节' : '正在准备综述章节'}</li>}
        </ul>
      </>}
    </div>}
    {(draft.images.length || draft.sectionIds.length) ? <ul className="chat-draft-items" aria-label="消息附带内容">
      {draft.images.map((image,index) => <li className="chat-draft-image" key={index}>
        <img src={'data:'+image.mimeType+';base64,'+image.data} alt={image.name}/>
        <button type="button" aria-label={'移除 '+image.name} disabled={blocked}
          onClick={() => setDraft(current => ({...current,images:current.images.filter((_,i) => i !== index)}))}><X size={13}/></button>
      </li>)}
      {draft.sectionIds.map(id => {
        const title = sections.find(section => section.id === id)?.title ?? id
        return <li className="chat-chip" key={id}><AtSign size={13} aria-hidden="true"/><span title={title}>{title}</span>
          <button type="button" aria-label={'移除 '+title} disabled={blocked}
            onClick={() => setDraft(current => ({...current,sectionIds:current.sectionIds.filter(section => section !== id)}))}><X size={13}/></button></li>
      })}
    </ul> : null}
    <textarea ref={promptRef} rows={3} maxLength={chatLimits.text} aria-label="消息"
      placeholder={waiting ? '正在整理回复…' : '围绕这篇综述提问…'}
      value={draft.text} readOnly={blocked} onChange={updateText} onPaste={event => {
        const images = Array.from(event.clipboardData.files)
        if (images.length && !blocked) {
          event.preventDefault()
          void addPictures(images)
        }
      }}/>
    <div className="chat-compose-actions">
      <input ref={fileInput} type="file" multiple accept={imageTypes.join(',')} aria-label="选择图片" hidden
        onChange={event => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          void addPictures(files)
        }}/>
      <div className="chat-compose-tools">
        <button ref={addButton} className="chat-icon-button" type="button" aria-label="添加内容" title="添加内容"
          aria-expanded={popup !== null} aria-controls={popup ? 'chat-add-content' : undefined} disabled={blocked}
          onClick={() => {setMention(null); setPopup(current => current ? null : 'add')}}><Plus size={19} aria-hidden="true"/></button>
        <button className="chat-icon-button" type="button" aria-label="添加图片" title="添加图片"
          disabled={blocked || reading || draft.images.length >= chatLimits.images}
          onClick={() => {setPopup(null); fileInput.current?.click()}}><ImagePlus size={18} aria-hidden="true"/></button>
      </div>
      <button className="chat-icon-button chat-send" type="submit" aria-label="发送" title="发送"
        disabled={!canSend}><ArrowUp size={19} aria-hidden="true"/></button>
    </div>
    {(loadError || error) && <p className="chat-compose-note" role="alert">{loadError || error}</p>}
    {!ready && <p className="chat-compose-note" role="status">综述原文准备好后即可发送。</p>}
  </form>
}
