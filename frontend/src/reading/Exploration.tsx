import {lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {PanelLeftClose, PanelLeftOpen, Scan, Columns2, Columns3, Eye, EyeOff} from 'lucide-react'
import type {NoteEntry,NoteProgress,PdfHost} from './notes/notebook'
import type {PdfSelection} from '../chat/readingPrompts'
import {bindPaneSplitters} from '../paneSplitters'
import type {ReadingResponse} from './ArchitectureReading'
import type {Job, Section} from './types'
import {getJson} from '../api'
import ReadingAssistance, {type AssistanceTab} from './ReadingAssistance'
import CitationPanel, {useReadingCitations,type CitationQuote,type PageBox,type ReadingCitations} from './ReadingCitations'
import {indexSurveyBranches, useResearchEvolution} from './researchEvolutionData'
import {useEvolutionSnapshot} from './useEvolutionSnapshot'
import {useSurveyMap} from './useSurveyMap'
import {surveyPaperDetails, type SurveyEvidence, type SurveyMap, type SurveyNode} from './surveyMap'
import './knowledge.css'
import {withPrintedSections} from './architectureSections'

const DocumentPdf=lazy(()=>import('./DocumentPdf'))
const Notebook=lazy(()=>import('./notes/NotePanel'))
const CitationRoadmap=lazy(()=>import('./CitationRoadmap'))
const ArchitectureReading=lazy(()=>import('./ArchitectureReading'))
const ResearchEvolution=lazy(()=>import('./ResearchEvolution'))
const tabs={pdf:'原文阅读',references:'综述导图',evolution:'研究演进'} as const
type Tab=keyof typeof tabs
type Outline = {pages:number; sections:Section[]; aliases?:Record<string,string>}

function readTab():Tab {
  const name=new URL(location.href).searchParams.get('tab') || 'pdf'
  return Object.hasOwn(tabs,name)?name as Tab:'pdf'
}
function readPage() {
  const page=Number(new URL(location.href).searchParams.get('page'))
  return Number.isSafeInteger(page) && page>0?page:1
}

function mapStatus(map:SurveyMap) {
  if (map.mode === 'agent') {
    const reviewed = map.nodes.filter(node => node.verifiedByAgent).length
    return `Agent 已核对 ${reviewed}/${map.nodes.length} 个节点`
  }
  return '原文导图'
}

export default function Knowledge({job}:{job:Job}) {
  const [noteCache]=useState(()=>new Map<string,ReadingResponse>())
  const [previewNode,setPreviewNode]=useState<string|null>(null)
  const [guideNames,setGuideNames]=useState<Record<string,string>>({})
  const [chatQuote,setChatQuote]=useState<PdfSelection|null>(null)
  const [noteEntry,setNoteEntry]=useState<NoteEntry|null>(null)
  const [noteProgress,setNoteProgress]=useState<NoteProgress>({})
  function reflectSavedAnswers(keys:string[]){
    setNoteProgress(prev=>{
      const saved=Object.keys(prev).filter(k=>k.startsWith('chat-')&&prev[k]==='saved')
      if(keys.length===saved.length&&keys.every(k=>prev[k]==='saved'))return prev
      const next={...prev}
      for(const key of saved)delete next[key]
      for(const key of keys)if(key.startsWith('chat-'))next[key]='saved'
      return next
    })
  }
  const entryConsumed=useCallback((entry:NoteEntry,ok:boolean)=>{
    setNoteProgress(values=>({...values,[entry.key]:ok?'saved':'failed'}))
    setNoteEntry(current=>current===entry?null:current)
  },[])
  useEffect(()=>{if(!noteEntry)return;const t=setTimeout(()=>entryConsumed(noteEntry,false),30000);return ()=>clearTimeout(t)},[noteEntry,entryConsumed])
  const [tab,setTab]=useState<Tab>(readTab)
  const [pdfVisited,setPdfVisited]=useState(tab==='pdf')
  const [{page,sectionId},setPosition]=useState(()=>({
    page:readPage(), sectionId:new URL(location.href).searchParams.get('section'),
  }))
  const [target,setTarget]=useState<{page:number; box?:PageBox}>(()=>({page:readPage()}))
  const [outline,setOutline]=useState<Outline|null>(null)
  const sections=outline?.sections ?? []
  const pages=outline?.pages ?? 0
  const aliases=outline?.aliases
  const visibleId=useCallback((id?:string|null)=>id ? (aliases?.[id] ?? id) : undefined,[aliases])
  const [graphSectionId,setGraphSectionId]=useState<string|null>(()=>new URL(location.href).searchParams.get('chapter'))
  const [conceptId,setConceptId]=useState<string|null>(()=>new URL(location.href).searchParams.get('concept'))
  const [focusId,setFocusId]=useState<string|null>(()=>new URL(location.href).searchParams.get('focus'))
  const [mapPaper,setMapPaper]=useState<string|undefined>(()=>new URL(location.href).searchParams.get('paper') || undefined)
  const [browseChapter,setBrowseChapter]=useState(Boolean(graphSectionId && !conceptId && !mapPaper))
  const architectureView=tab!=='pdf'
  const survey=useSurveyMap(job.id, architectureView && job.has_reader)
  const rawMap=survey.map?.status==='ready' && !survey.error ? survey.map : undefined
  const map=useMemo(()=>tab==='references'?withPrintedSections(rawMap,outline?.sections):rawMap,[rawMap,outline?.sections,tab])
  const showEvolution=tab==='evolution' && job.has_reader && !!map
  const evolution=useResearchEvolution(job.id,showEvolution,map)
  const notes=useEvolutionSnapshot(job.id,showEvolution,map?.mapVersion)
  const mapFailed=survey.map?.status==='failed'
  const mapError=survey.error || (mapFailed ? survey.map?.message || '综述导图生成失败。' : '')
  const mapProgress=survey.map?.stage==='literature' ? '正在核对关联文献…' : '正在生成综述导图…'
  const index=useMemo(()=>indexSurveyBranches(map),[map])
  const chapterConcepts=useMemo(()=> browseChapter && graphSectionId ? [...index.byId.values()].filter(n=>
    n.evidence.some(e=>visibleId(e.sectionId)===visibleId(graphSectionId)) || n.papers.some(p=>visibleId(p.evidence.sectionId)===visibleId(graphSectionId))) : [],
    [browseChapter,index,graphSectionId,visibleId])
  const owners=mapPaper ? index.owners.get(mapPaper) : undefined
  const namedConcept=conceptId ? index.byId.get(conceptId) : undefined
  const concept=owners?.find(n=>n.id===conceptId) ?? owners?.[0] ?? namedConcept ?? chapterConcepts[0]
  const readingFocus=concept && owners?.length ? index.paths.get(concept.id)?.find(n=>n.id===focusId) : undefined
  // Old bookmarks may point to an item that was never assigned to this taxonomy.
  useEffect(()=>{
    if (!architectureView || !map) return
    if (mapPaper && !owners?.length) {
      setMapPaper(undefined)
      setGraphSectionId(null)
      setBrowseChapter(false)
    }
    if (conceptId && !namedConcept && (outline || !conceptId.startsWith('ar-section:'))) {
      setConceptId(owners?.[0]?.id ?? null)
      if (!owners?.length) setGraphSectionId(null)
    }
  },[architectureView,map,mapPaper,owners,conceptId,namedConcept,outline])
  const [outlineError,setOutlineError]=useState('')
  const [retry,setRetry]=useState(0)
  const [outlineOpen,setOutlineOpen]=useState(true)
  const [inspectorOpen,setInspectorOpen]=useState(true)
  const [host,setHost]=useState<PdfHost|null>(null)
  const [cropMode,setCropMode]=useState(false)
  const [marksVisible,setMarksVisible]=useState(true)
  const stopCrop=useCallback(()=>setCropMode(false),[])
  const [focus,setFocus]=useState(false)
  const [assistance,setAssistance]=useState<AssistanceTab>(()=>!architectureView&&new URL(location.href).searchParams.get('notes')==='1'?'notes':'citations')
  const focused=focus&&!architectureView&&assistance==='notes'&&inspectorOpen
  const writing=assistance==='notes'&&inspectorOpen&&!architectureView
  const openNotes=useCallback((showPanel:boolean)=>{
    setInspectorOpen(true);setAssistance('notes')
    if(showPanel)setMobile('evidence')
  },[])
  const grid=useRef<HTMLDivElement>(null)
  const leftHandle=useRef<HTMLDivElement>(null)
  const rightHandle=useRef<HTMLDivElement>(null)
  const citationContent=useRef<HTMLDivElement>(null)
  const chapterList=useRef<HTMLElement>(null)
  useLayoutEffect(()=>{
    const workspace=grid.current!
    return bindPaneSplitters(workspace,{
      left:{element:leftHandle.current,paneId:'knowledge-outline',label:'文章目录'},
      right:{element:rightHandle.current,paneId:'knowledge-inspector',label:'阅读辅助'},
    },writing?'chat2flow.notes.widths.'+(focused?'focus':'normal'):architectureView?'chat2flow.architecture.widths.v1':'java-cam.deal-survey.panel-widths.v1',widths=>{
      if(widths) {
        workspace.style.setProperty('--outline-width',widths.left+'px')
        workspace.style.setProperty('--inspector-width',widths.right+'px')
      } else {
        workspace.style.removeProperty('--outline-width')
        workspace.style.removeProperty('--inspector-width')
      }
    })
  },[outlineOpen,inspectorOpen,writing,focused,architectureView])
  const citations=useReadingCitations(job, aliases)
  const blocks=citations.data?.blocks
  const blocksByPage=useMemo(()=>{
    const grouped=new Map<number,ReadingCitations['blocks']>()
    for(const block of blocks ?? []) {
      const pageBlocks=grouped.get(block.page)
      if(pageBlocks) pageBlocks.push(block)
      else grouped.set(block.page,[block])
    }
    return grouped
  },[blocks])
  const firstBlock=blocksByPage.get(page)?.[0]
  // The first text on a page may continue the previous section before the next heading.
  const activeSection=sections.find(s=>s.id===visibleId(sectionId))
    ?? sections.find(s=>s.id===firstBlock?.sectionId)
    ?? sections.find(s=>s.page===page)
    ?? sections.filter(s=>s.page!=null && s.page<page).at(-1)
  const selectedPaper=mapPaper ? concept?.papers.find(p=>p.referenceId===mapPaper) : undefined
  const conceptSection=graphSectionId ?? selectedPaper?.evidence.sectionId
    ?? (concept?.evidence.find(e=>e.kind==='text') ?? concept?.evidence[0])?.sectionId
  const panelSection=architectureView ? sections.find(s=>s.id===visibleId(conceptSection)) : activeSection
  const nextSection=panelSection && sections.slice(sections.indexOf(panelSection)+1)
    .find(s=>citations.data?.sections[s.id]?.some(ref=>citations.data?.references[ref.id]))
  useLayoutEffect(()=>{
    citationContent.current?.scrollTo(0,0)
  },[tab,panelSection?.id,concept?.id,mapPaper])
  const [mobile,setMobile]=useState('body')
  const openOnMobile=useRef(assistance==='notes'&&matchMedia('(max-width:860px)').matches)
  useEffect(()=>{
    if(host&&openOnMobile.current){
      openOnMobile.current=false
      setMobile('evidence')
    }
  },[host])
  useLayoutEffect(()=>{
    if(tab!=='pdf' && outlineOpen) {
      chapterList.current?.querySelector('[aria-current="location"]')?.scrollIntoView({block:'nearest'})
    }
  },[panelSection?.id,tab,outlineOpen,mobile])
  // Some saved chapter links predate physical page numbers in the URL.
  const initialChapter=useRef(new URL(location.href).searchParams.has('page') ? null : sectionId)
  const prefix='/api/jobs/'+job.id
  useEffect(()=>{
    if(!job.has_reader) return
    const abort=new AbortController()
    setOutlineError('')
    getJson<Outline>(prefix+'/outline',abort.signal)
      .then(r=>{
        if(abort.signal.aborted) return
        setOutline(r)
        const id=initialChapter.current
        const chapter=r.sections.find(section=>section.id===(id && (r.aliases?.[id] ?? id)))
        initialChapter.current=null
        if(chapter?.page && readPage()===1) {
          setTarget({page:chapter.page})
          setPosition({page:chapter.page,sectionId:chapter.id})
        } else if(r.pages>0 && readPage()>r.pages) {
          setTarget({page:1})
          setPosition({page:1,sectionId:null})
        }
      })
      .catch(e=>{if(!abort.signal.aborted)setOutlineError(e.message)})
    return ()=>abort.abort()
  },[prefix,job.has_reader,retry])
  useEffect(()=>{
    const url=new URL(location.href)
    if(url.searchParams.has('tab') && url.searchParams.get('tab')!==tab) url.searchParams.set('tab',tab)
    if(assistance==='notes'&&!architectureView) url.searchParams.set('notes','1')
    else { url.searchParams.delete('notes');url.searchParams.delete('block') }
    url.searchParams.delete('figure')
    url.searchParams.delete('method')
    if(architectureView && graphSectionId) url.searchParams.set('chapter',graphSectionId)
    else url.searchParams.delete('chapter')
    if(architectureView && conceptId) url.searchParams.set('concept',conceptId)
    else url.searchParams.delete('concept')
    url.searchParams.delete('scope')
    if(architectureView && mapPaper) url.searchParams.set('paper',mapPaper)
    else url.searchParams.delete('paper')
    // Keep the timeline's reading position when a paper's owning category is deeper.
    if (architectureView && mapPaper && focusId && (!map || readingFocus?.id===focusId))
      url.searchParams.set('focus',focusId)
    else url.searchParams.delete('focus')
    if(!initialChapter.current) {
      url.searchParams.set('page',String(page))
      if(activeSection) url.searchParams.set('section',activeSection.id)
      else if(sections.length) url.searchParams.delete('section')
    }
    if(url.href!==location.href) history.replaceState(history.state,'',url)
  },[page,activeSection,sections,tab,architectureView,graphSectionId,conceptId,mapPaper,map,focusId,readingFocus,assistance])
  function appendNote(entry:NoteEntry) {
    if(noteEntry)return
    setNoteEntry(entry)
    setNoteProgress(v=>({...v,[entry.key]:'saving'}))
    setPdfVisited(true)
  }
  function viewAnswer(key:string) {
    if(architectureView)goToPdf(page,sectionId)
    openNotes(true)
    requestAnimationFrame(()=>grid.current?.querySelector('[data-answer="'+CSS.escape(key)+'"]')?.scrollIntoView({block:'start'}))
  }
  function selectTab(next:Tab) {
    setCropMode(false)
    if(next!==tab) {
      const url=new URL(location.href);url.searchParams.set('tab',next)
      history.pushState(history.state,'',url)
      setTab(next)
      if(next==='pdf') {
        setPdfVisited(true)
        setTarget({page})
        setConceptId(null)
        setFocusId(null)
        setMapPaper(undefined)
        setGraphSectionId(null)
        setBrowseChapter(false)
      }
      setAssistance('citations')
    }
    setMobile('body')
  }
  const onPage=useCallback((value:number)=>{
    setPosition(current=>current.page===value ? current : {page:value,sectionId:null})
  },[])
  function goToPdf(value:number,sectionId:string|null,box?:PageBox) {
    selectTab('pdf')
    setTarget({page:value,box})
    setPosition({page:value,sectionId})
    if(assistance!=='notes')setAssistance('citations')
  }
  function blockAt(page:number,blockIndex?:number|null) {
    return blocksByPage.get(page)?.find(block=>block.blockIndex===blockIndex)
  }
  function locate(value:number,blockIndex?:number,section?:string) {
    if(!Number.isInteger(value) || value<1 || (pages && value>pages)) return
    const block=blockAt(value,blockIndex)
    goToPdf(value,block?.sectionId ?? section ?? (value===page ? activeSection?.id ?? null : null),block?.box)
  }
  function locateQuote(quote:CitationQuote,section?:Section) {
    if(!quote.page) return
    const block=blockAt(quote.page,quote.blockIndex)
    goToPdf(quote.page,block?.sectionId ?? section?.id ?? panelSection?.id ?? null,block?.box)
  }
  function selectConcept(node?:SurveyNode, paperId?:string, focus?:string) {
    setPreviewNode(null)
    const evidence=node?.papers.find(p=>p.referenceId===paperId)?.evidence
      ?? node?.evidence.find(e=>e.kind==='text') ?? node?.evidence[0]
    setGraphSectionId(evidence?.sectionId ?? null)
    setBrowseChapter(false)
    setConceptId(node?.id ?? null)
    setFocusId(paperId && focus!==node?.id ? focus ?? null : null)
    setMapPaper(paperId)
  }
  function locateMapEvidence(e:SurveyEvidence,box?:PageBox) {
    if(box){goToPdf(e.page,e.sectionId||null,box);return}
    locate(e.page,e.blockIndex ?? undefined,e.sectionId)
  }
  function readSectionAt(physicalPage:number,x:number,y:number,input:'tap'|'scroll') {
    const block=blocksByPage.get(physicalPage)?.find(({box:[left,top,right,bottom]})=>
      x>=left && x<=right && y>=top && y<=bottom)
    if(!block) return
    setPosition(current=>current.page===physicalPage && current.sectionId===block.sectionId ? current : {page:physicalPage,sectionId:block.sectionId})
    if(input==='tap'&&assistance!=='notes') setAssistance('citations')
  }
  function sectionSelect(section:Section) {
    if(architectureView) {
      setGraphSectionId(section.id)
      setBrowseChapter(true)
      setConceptId(null)
      setFocusId(null)
      setMapPaper(undefined)
      setAssistance('citations')
      setMobile('body')
      return
    }
    const first=section.page==null ? undefined : blocksByPage.get(section.page)?.find(b=>b.sectionId===section.id)
    goToPdf(section.page ?? page,section.id,first?.box)
  }
  const waiting=<p role="status" className="knowledge-empty">{job.message || '正在整理章节与引用。'}</p>
  const mapNotice=<div className="knowledge-empty survey-map-pending" role={mapError ? 'alert' : 'status'}>
    <p>{mapError || mapProgress}</p>
    {survey.error ? <button onClick={survey.reread}>重新读取</button> :
      mapFailed && survey.map?.canRefine && <button onClick={survey.retry}>重试</button>}
  </div>
  const OutlineIcon=outlineOpen?PanelLeftClose:PanelLeftOpen
  function architecturePanel() {
    if (!job.has_reader) return waiting
    if (!map) return <p className="reading-citation-empty">导图就绪后，这里会显示综述的分类依据。</p>
    const title=selectedPaper ? surveyPaperDetails(selectedPaper,citations.data?.references[selectedPaper.referenceId]).title
      : concept?.label || map.rootLabel || map.title || '综述概览'
    return <Suspense fallback={<p role="status">正在打开架构解读…</p>}>
      <ArchitectureReading cache={noteCache} jobId={job.id} map={map} title={title} node={concept} paperId={selectedPaper?.referenceId}
        onChapter={browseChapter?undefined:setGraphSectionId}
        onLocate={locateMapEvidence} onPreview={setPreviewNode} onNames={setGuideNames}
        onChoose={(id,ref)=>{if(!id){selectConcept(undefined);return}const next=map.nodes.find(n=>n.id===id);if(next)selectConcept(next,ref);else if(id.startsWith('ar-section:')){const s=sections.find(s=>'ar-section:'+s.id===id);if(s?.page)goToPdf(s.page,s.id)}}}
        onOpenNotes={()=>{goToPdf(page,sectionId);openNotes(true)}}
        noteProgress={noteProgress} onNote={appendNote}/>
    </Suspense>
  }
  return <div className="knowledge" data-mobile={mobile} data-architecture={architectureView && assistance==='citations'} data-outline-open={outlineOpen} data-inspector-open={inspectorOpen} data-writing={writing} data-focused={focused}>
    <div className="knowledge-mobile"><button aria-current={mobile==='outline' || undefined} onClick={()=>setMobile('outline')}>文章目录</button><button aria-current={mobile==='body' || undefined} onClick={()=>setMobile('body')}>阅读区</button><button aria-current={mobile==='evidence' || undefined} onClick={()=>setMobile('evidence')}>阅读辅助</button></div>
    <div className="knowledge-grid" ref={grid}>
      <aside className="knowledge-outline" id="knowledge-outline"><div className="knowledge-heading"><h2>文章目录</h2><button type="button" aria-label={outlineOpen?'收起文章目录':'展开文章目录'} title={outlineOpen?'收起文章目录':'展开文章目录'} aria-expanded={outlineOpen} aria-controls="knowledge-chapters" onClick={()=>setOutlineOpen(!outlineOpen)}><OutlineIcon size={17}/></button></div>
        <nav id="knowledge-chapters" ref={chapterList} aria-label="文章章节">{sections.map(s=><button style={{paddingInlineStart:10+Math.min(s.level,4)*7}} key={s.id} onClick={()=>sectionSelect(s)} aria-current={s.id===panelSection?.id?'location':undefined}>
        {s.level === 0 ? '篇首' : s.title}</button>)}
        {!sections.length && <p>{outlineError || (outline?'这篇综述没有解析出的章节。':job.has_reader?'正在读取目录…':job.message)}</p>}
        {outlineError && <button onClick={()=>setRetry(x=>x+1)}>重新读取</button>}</nav>
      </aside>
      <section className="knowledge-main"><nav className="knowledge-tabs" aria-label="阅读视图">{(Object.keys(tabs) as Tab[]).map(id=>
        <button key={id} onClick={()=>selectTab(id)} aria-current={tab===id?'page':undefined}>{tabs[id]}</button>)}
        {tab==='pdf'&&<div className="reading-note-actions">
          <button type="button" aria-label="原文标记" title={marksVisible?'隐藏原文标记':'显示原文标记'}
            aria-pressed={marksVisible} disabled={!host||!job.has_reader} onClick={()=>setMarksVisible(value=>!value)}>
            {marksVisible?<Eye size={16}/>:<EyeOff size={16}/>}
          </button>
          <button type="button" title={cropMode?'取消区域摘录':'区域摘录'} aria-pressed={cropMode} disabled={!host||!job.has_reader}
            onClick={()=>{openNotes(false);setCropMode(!cropMode);setMobile('body')}}><Scan size={15}/><span>{cropMode?'取消框选':'区域摘录'}</span></button>
          <button type="button" className="reading-focus" title={focused?'常规布局':'精读布局'} aria-pressed={focused}
            onClick={()=>{openNotes(false);setFocus(!focused);setOutlineOpen(true)}}>{focused?<Columns3 size={15}/>:<Columns2 size={15}/>}{focused?'常规':'精读'}</button>
        </div>}
        {tab==='references' && map && <span className="survey-map-status" role="status">{mapStatus(map)}</span>}
      </nav>
        {pdfVisited && <div className="knowledge-pdf-panel" hidden={tab!=='pdf'}><Suspense fallback={<p className="knowledge-empty" role="status">正在载入视图…</p>}>
          <DocumentPdf doc={job.id} active={tab==='pdf'} target={target} onPage={onPage} onPoint={readSectionAt} onHost={setHost}/>
        </Suspense></div>}
        {tab!=='pdf' && <Suspense key={tab} fallback={<p className="knowledge-empty" role="status">正在载入视图…</p>}>
        {!job.has_reader ? waiting : !map ? mapNotice :
         tab==='evolution' ? <ResearchEvolution jobId={job.id} evolution={evolution} notes={notes} map={map} conceptId={readingFocus?.id ?? concept?.id} paperId={owners?.length ? mapPaper : undefined}
           onRefreshMap={survey.reread} onSelect={selectConcept} onLocate={locate}/> : <>
           {citations.error && <div className="survey-map-notice" role="alert">文献详情暂时无法读取。
             <button onClick={citations.retry}>重新读取书目</button></div>}
           {browseChapter && graphSectionId && !concept && <div className="survey-map-notice" role="status">本节尚无可定位的概念。
             {panelSection?.page && <button onClick={()=>locate(panelSection.page!,undefined,panelSection.id)}>阅读本节原文</button>}</div>}
           <CitationRoadmap title={map.title} map={map} names={assistance==='citations'?guideNames:undefined} references={citations.data?.references}
             selectedId={concept?.id} paperId={mapPaper} previewNode={previewNode} onSelect={selectConcept}/>
         </>}
        </Suspense>}
      </section>
      <ReadingAssistance jobId={job.id} active={assistance} onSelect={id=>{stopCrop();setAssistance(id)}} showingArchitecture={architectureView}
        notebook={host&&job.has_reader?<Suspense fallback={waiting}><Notebook host={host} job={job} sections={sections} active={tab==='pdf'} entry={noteEntry} onEntry={entryConsumed}
          onAsk={quote=>{stopCrop();setChatQuote(quote);setInspectorOpen(true);setMobile('evidence');setAssistance('chat')}}
          onLocate={locate} onSavedAnswers={reflectSavedAnswers}
          shown={writing} marksVisible={marksVisible} showMarks={()=>setMarksVisible(true)}
          cropMode={cropMode} stopCrop={stopCrop} openNotes={openNotes} openPdf={()=>setMobile('body')}/></Suspense>:waiting}
        chatProps={{ready:job.has_reader, sections,quote:chatQuote,clearQuote:quote=>setChatQuote(current=>current===quote?null:current),
          notes:{progress:noteProgress,busy:!!noteEntry,save:appendNote,open:viewAnswer},
          onLocate:(value,block,section) => { locate(value,block,section); setAssistance('chat') }}}
        citationPanel={citationContent} open={inspectorOpen} onToggle={()=>setInspectorOpen(!inspectorOpen)}>
        {architectureView ? architecturePanel() : <CitationPanel {...citations} section={panelSection} onLocate={q=>locateQuote(q,panelSection)}
          job={job} nextSection={nextSection} onNextSection={sectionSelect}/>}
      </ReadingAssistance>
      {outlineOpen&&!focused && <div className="pane-splitter" ref={leftHandle}/>}
      {inspectorOpen && <div className="pane-splitter" ref={rightHandle}/>}
    </div></div>
}
