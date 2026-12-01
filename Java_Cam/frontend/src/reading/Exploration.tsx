import {lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {createRoot} from 'react-dom/client'
import {PanelLeftClose, PanelLeftOpen} from 'lucide-react'
import {bindPaneSplitters} from '../paneSplitters'
import type {Job, Section} from './types'
import {getJson} from '../api'
import ReadingAssistance, {type AssistanceTab} from './ReadingAssistance'
import CitationPanel, {CitationHeading,ReferenceRow,useReadingCitations,type CitationQuote,type PageBox,type ReadingCitations} from './ReadingCitations'
import {useSurveyMap} from './useSurveyMap'
import type {SurveyEvidence, SurveyMap, SurveyNode} from './surveyMap'
import './knowledge.css'

const DocumentPdf=lazy(()=>import('./DocumentPdf'))
const CitationRoadmap=lazy(()=>import('./CitationRoadmap'))
const SurveyMapInspector=lazy(()=>import('./SurveyMapInspector'))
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
    if (map.status === 'building') return '正在核对关联文献'
    const reviewed = map.nodes.filter(node => node.verifiedByAgent).length
    return `Agent 已核对 ${reviewed}/${map.nodes.length} 个节点`
  }
  const source = map.structure === 'author-figure' ? '原图预览' : '正文预览'
  return map.status === 'building' ? source + ' · Agent 生成中' : source
}

function Knowledge({job}:{job:Job}) {
  const [tab,setTab]=useState<Tab>(readTab)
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
  const [conceptId,setConceptId]=useState<string|null|undefined>(()=>new URL(location.href).searchParams.get('concept') ?? undefined)
  const [browseChapter,setBrowseChapter]=useState(Boolean(graphSectionId && !conceptId))
  const [mapPaper,setMapPaper]=useState<string|undefined>(()=>new URL(location.href).searchParams.get('paper') || undefined)
  const survey=useSurveyMap(job.id, tab==='references' && job.has_reader)
  const map=survey.map
  const chapterConcepts=useMemo(()=> graphSectionId ? map?.nodes.filter(n=>
    n.evidence.some(e=>visibleId(e.sectionId)===visibleId(graphSectionId)) || n.papers.some(p=>visibleId(p.evidence.sectionId)===visibleId(graphSectionId))) ?? [] : [],
    [map,graphSectionId,visibleId])
  const defaultConcept=useMemo(()=>{
    if (!map) return
    const parents=new Set(map.nodes.map(n=>n.parentId))
    return map.nodes.find(n=>n.papers.length && !parents.has(n.id))
  },[map])
  const concept=map?.nodes.find(n=>n.id===conceptId) ?? chapterConcepts[0]
    ?? (conceptId===undefined && !graphSectionId ? defaultConcept : undefined)
  const [selection,setSelection]=useState<{id:string; sectionId?:string}|null>(null)
  const [outlineError,setOutlineError]=useState('')
  const [retry,setRetry]=useState(0)
  const [outlineOpen,setOutlineOpen]=useState(true)
  const [inspectorOpen,setInspectorOpen]=useState(true)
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
    },'java-cam.deal-survey.panel-widths.v1',widths=>{
      if(widths) {
        workspace.style.setProperty('--outline-width',widths.left+'px')
        workspace.style.setProperty('--inspector-width',widths.right+'px')
      } else {
        workspace.style.removeProperty('--outline-width')
        workspace.style.removeProperty('--inspector-width')
      }
    })
  },[outlineOpen,inspectorOpen])
  const [assistance,setAssistance]=useState<AssistanceTab>('citations')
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
  const conceptSection=graphSectionId ?? concept?.papers.find(p=>p.referenceId===mapPaper)?.evidence.sectionId
    ?? (concept?.evidence.find(e=>e.kind==='text') ?? concept?.evidence[0])?.sectionId
  const panelSection=tab==='references' ? sections.find(s=>s.id===visibleId(conceptSection)) : activeSection
  const nextSection=panelSection && sections.slice(sections.indexOf(panelSection)+1)
    .find(s=>citations.data?.sections[s.id]?.some(ref=>citations.data?.references[ref.id]))
  useLayoutEffect(()=>{
    citationContent.current?.scrollTo(0,0)
  },[tab,panelSection?.id,selection,concept?.id,mapPaper])
  const [mobile,setMobile]=useState(()=>tab==='references' && conceptId && mapPaper ? 'evidence' : 'body')
  useLayoutEffect(()=>{
    if(tab==='references' && outlineOpen) {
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
    url.searchParams.delete('figure')
    url.searchParams.delete('method')
    if(tab==='references' && graphSectionId) url.searchParams.set('chapter',graphSectionId)
    else url.searchParams.delete('chapter')
    const displayedConcept=conceptId===undefined && !graphSectionId ? concept?.id : conceptId
    if(tab==='references' && displayedConcept) url.searchParams.set('concept',displayedConcept)
    else url.searchParams.delete('concept')
    if(tab==='references' && conceptId && mapPaper) url.searchParams.set('paper',mapPaper)
    else url.searchParams.delete('paper')
    if(!initialChapter.current) {
      url.searchParams.set('page',String(page))
      if(activeSection) url.searchParams.set('section',activeSection.id)
      else if(sections.length) url.searchParams.delete('section')
    }
    if(url.href!==location.href) history.replaceState(history.state,'',url)
  },[page,activeSection,sections,tab,graphSectionId,conceptId,concept?.id,mapPaper])
  function selectTab(next:Tab) {
    if(next!==tab) {
      const url=new URL(location.href);url.searchParams.set('tab',next)
      history.pushState(history.state,'',url)
      setTab(next)
      setSelection(null)
      setConceptId(next==='references' ? undefined : null)
      setBrowseChapter(false)
      setMapPaper(undefined)
      setGraphSectionId(null)
      if(next==='pdf') setTarget({page})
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
    setAssistance('citations')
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
  function selectConcept(node?:SurveyNode, paperId?:string) {
    const evidence=node?.papers.find(p=>p.referenceId===paperId)?.evidence
      ?? node?.evidence.find(e=>e.kind==='text') ?? node?.evidence[0]
    setGraphSectionId(evidence?.sectionId ?? null)
    setBrowseChapter(false)
    setConceptId(node?.id ?? null)
    setMapPaper(paperId)
    setAssistance('citations')
    setInspectorOpen(true)
    if(paperId && matchMedia('(max-width:860px)').matches) setMobile('evidence')
  }
  function locateMapEvidence(e:SurveyEvidence) {
    locate(e.page,e.blockIndex ?? undefined,e.sectionId)
  }
  function inspectPaper(id:string, sectionId?:string) {
    setSelection({id, sectionId})
    setAssistance('citations')
    setInspectorOpen(true)
    if(matchMedia('(max-width:860px)').matches) setMobile('evidence')
  }
  function readSectionAt(physicalPage:number,x:number,y:number,input:'tap'|'scroll') {
    const block=blocksByPage.get(physicalPage)?.find(({box:[left,top,right,bottom]})=>
      x>=left && x<=right && y>=top && y<=bottom)
    if(!block) return
    setPosition(current=>current.page===physicalPage && current.sectionId===block.sectionId ? current : {page:physicalPage,sectionId:block.sectionId})
    if(input==='tap') setAssistance('citations')
  }
  function sectionSelect(section:Section) {
    if(tab==='references') {
      setGraphSectionId(section.id)
      setBrowseChapter(true)
      setConceptId(null)
      setMapPaper(undefined)
      setAssistance('citations')
      setMobile('body')
      return
    }
    const first=section.page==null ? undefined : blocksByPage.get(section.page)?.find(b=>b.sectionId===section.id)
    goToPdf(section.page ?? page,section.id,first?.box)
  }
  const selectedPaper=selection && citations.data?.references[selection.id]
  const citedIn=selection ? sections.filter(s=>citations.data?.sections[s.id]?.some(ref=>ref.id===selection.id)) : []
  const evidenceSection=citedIn.find(s=>s.id===visibleId(selection?.sectionId)) ?? citedIn[0]
  const quotes=(selection && evidenceSection && citations.data?.sections[evidenceSection.id]?.find(ref=>ref.id===selection.id)?.quotes) || []
  const waiting=<p role="status" className="knowledge-empty">{job.message || '正在整理章节与引用。'}</p>
  const OutlineIcon=outlineOpen?PanelLeftClose:PanelLeftOpen
  return <div className="knowledge" data-mobile={mobile} data-outline-open={outlineOpen} data-inspector-open={inspectorOpen}>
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
        {tab==='references' && map && <span className="survey-map-status" role="status">{mapStatus(map)}</span>}
      </nav>
        <Suspense fallback={<p className="knowledge-empty" role="status">正在载入视图…</p>}>
        {tab==='pdf'? <DocumentPdf doc={job.id} target={target} onPage={onPage} onPoint={readSectionAt}/>:
         !job.has_reader? waiting :tab==='evolution'? <ResearchEvolution jobId={job.id} onLocate={locate} onInspect={inspectPaper}/>:
         map ? <>
           {(survey.error || map.status==='failed') && <div className="survey-map-notice" role="alert">{survey.error || map.message}
             <button onClick={survey.retry}>重试</button></div>}
           {citations.error && <div className="survey-map-notice" role="alert">文献详情暂时无法读取。
             <button onClick={citations.retry}>重新读取书目</button></div>}
           {graphSectionId && !concept && <div className="survey-map-notice" role="status">本节尚无可定位的概念。
             {panelSection?.page && <button onClick={()=>locate(panelSection.page!,undefined,panelSection.id)}>阅读本节原文</button>}</div>}
           <CitationRoadmap title={map.title} map={map} references={citations.data?.references}
             selectedId={concept?.id} paperId={mapPaper} onSelect={selectConcept}/>
         </> : <div className="knowledge-empty" role={survey.error ? 'alert' : 'status'}>{survey.error || '正在提取原文中的概念与分类…'}
           {survey.error && <button onClick={survey.retry}>重新读取</button>}</div>}
        </Suspense>
      </section>
      <ReadingAssistance jobId={job.id} active={assistance} onSelect={setAssistance} showingMap={tab==='references'}
        citationPanel={citationContent} open={inspectorOpen} onToggle={()=>setInspectorOpen(!inspectorOpen)} onLocate={locate}>
        {tab==='references' ? map ? <Suspense fallback={null}>
          {browseChapter && chapterConcepts.length>1 && <label className="chapter-concepts">本节关联概念
            <select value={concept?.id} onChange={e=>{setConceptId(e.target.value); setMapPaper(undefined)}}>
              {chapterConcepts.map(n=><option key={n.id} value={n.id}>{n.label}</option>)}</select></label>}
          <SurveyMapInspector map={map} node={concept} paperId={mapPaper} sections={sections}
            references={citations.data?.references} onLocate={locateMapEvidence} onSelect={selectConcept}/>
        </Suspense> : <p role="status">{survey.error || '正在读取导图依据…'}</p> : selection && tab!=='pdf' ? selectedPaper ? <>
          <CitationHeading title="引用论文" section={evidenceSection} count={1}/>
          <ol className="reading-citation-list" aria-label="选中论文">
            <ReferenceRow reference={selectedPaper} quotes={quotes} onLocate={q=>locateQuote(q,evidenceSection)}/>
          </ol>
        </> : <div className="reading-citation-empty" role="status">
          {citations.error || (citations.data ? '未找到这篇论文的引文记录。' : '正在读取引文记录…')}
          {citations.error && <button onClick={citations.retry}>重新读取引用</button>}
        </div> : <CitationPanel {...citations} section={panelSection} onLocate={q=>locateQuote(q,panelSection)}
          job={job} nextSection={nextSection} onNextSection={sectionSelect}/>}
      </ReadingAssistance>
      {outlineOpen && <div className="pane-splitter" ref={leftHandle}/>}
      {inspectorOpen && <div className="pane-splitter" ref={rightHandle}/>}
    </div></div>
}

export function mountKnowledge(job:Job) {
  const host=document.createElement('div');host.id='knowledge-workspace'
  document.getElementById('main')!.append(host)
  const root=createRoot(host)
  root.render(<Knowledge key={job.id} job={job}/>)
  return {update(next:Job){root.render(<Knowledge key={next.id} job={next}/>)},dispose(){root.unmount();host.remove()}}
}
