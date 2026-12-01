import {useEffect, useMemo, useState} from 'react'
import {ArrowRight} from 'lucide-react'
import type {Job, Section} from './types'
import {getJson} from '../api'
import ReferenceLinks from './ReferenceLinks'
import {referenceTitle, type ReferenceSource} from './reference'
import './reading-citations.css'

export type PageBox = [number, number, number, number]
export type CitationQuote = {text:string; page:number|null; blockIndex:number|null; source?:string}
type SectionReference = {id:string; quotes:CitationQuote[]}
export type ReadingCitations = {
  references:Record<string, ReferenceSource>
  sections:Record<string, SectionReference[]>
  blocks:{blockIndex:number; page:number; sectionId:string; box:PageBox}[]
}
function groupVisibleSections(data?:ReadingCitations, aliases?:Record<string,string>) {
  if (!data || !aliases || !Object.keys(aliases).length) return data
  const sections = {...data.sections}
  for (const [hidden, owner] of Object.entries(aliases)) {
    const hiddenRefs = sections[hidden] ?? []
    delete sections[hidden]
    if (!hiddenRefs.length) continue
    const refs = new Map((sections[owner] ?? []).map(r => [r.id, r]))
    for (const ref of hiddenRefs) {
      const same = refs.get(ref.id)
      refs.set(ref.id, same ? {...ref, quotes:[...same.quotes, ...ref.quotes]} : ref)
    }
    sections[owner] = [...refs.values()]
  }
  const blocks = data.blocks.map(block => aliases[block.sectionId] ?
    {...block, sectionId:aliases[block.sectionId]} : block)
  return {...data, sections, blocks}
}

export function useReadingCitations(job:Job, aliases?:Record<string,string>) {
  const [data, setData] = useState<ReadingCitations>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const checking = job.link_check?.status === 'queued' || job.link_check?.status === 'running'
  useEffect(() => {
    if (!job.has_reader) return
    const request = new AbortController()
    setError('')
    getJson<ReadingCitations>('/api/jobs/' + job.id + '/reading-citations', request.signal)
      .then(result => {if (!request.signal.aborted) setData(result)})
      .catch(error => {if (!request.signal.aborted) setError(error.message)})
    return () => request.abort()
  }, [job.id, job.has_reader, checking, job.link_check?.checked_at, attempt])
  const grouped = useMemo(() => groupVisibleSections(data, aliases), [data, aliases])
  return {data:grouped, error, retry:() => setAttempt(n => n + 1)}
}

export function CitationHeading({title, section, count}:{title:string; section?:Section; count?:number}) {
  return <header className="reading-citation-caption">
    <div className="reading-citation-count">
      <h3>{title}</h3>
      {count !== undefined && <span>{count} 篇</span>}
    </div>
    {section && <h4>{section.level === 0 ? '篇首' : section.title}</h4>}
  </header>
}

function Excerpt({quote, onLocate, reference}:{
  quote:CitationQuote; onLocate:(q:CitationQuote)=>void; reference?:ReferenceSource
}) {
  const source = quote.source === 'pdf' ? '原 PDF 摘录' : '综述引用位置'
  return <figure className="reading-quote">
    <figcaption>
      {quote.page ? <button type="button" aria-label={`定位第 ${quote.page} 页原文`} onClick={() => onLocate(quote)}>
        {source} · 第 {quote.page} 页
      </button> : <span>{source}</span>}
      {reference && <span className="reading-citation-meta"><ReferenceLinks reference={reference}/></span>}
    </figcaption>
    <blockquote>{quote.text}</blockquote>
  </figure>
}

export function ReferenceRow({reference, quotes, onLocate}: {
  reference:ReferenceSource; quotes:CitationQuote[]; onLocate:(quote:CitationQuote)=>void
}) {
  return <li className="reading-citation">
    <h4 className="reading-citation-title">
      {reference.number != null && <><span>[{reference.number}]</span>{' '}</>}
      {referenceTitle(reference)}
    </h4>
    {quotes.length ? <Excerpt quote={quotes[0]} onLocate={onLocate} reference={reference}/> : <>
      <div className="reading-citation-meta"><ReferenceLinks reference={reference}/></div>
      <p className="reading-citation-note">本节暂无可定位的引文摘录。</p>
    </>}
    {quotes.length > 1 && <details>
      <summary>其余 {quotes.length - 1} 处原文</summary>
      {quotes.slice(1).map((quote,index) => <Excerpt key={index} quote={quote} onLocate={onLocate}/>)}
    </details>}
  </li>
}

export default function CitationPanel({data, error, retry, job, section, onLocate, nextSection, onNextSection}: {
  data:ReadingCitations|undefined; error:string; retry:()=>void; job:Job; section:Section|undefined
  onLocate:(quote:CitationQuote)=>void; nextSection?:Section; onNextSection:(section:Section)=>void
}) {
  const references = section && data ? (data.sections[section.id] ?? []).filter(({id}) => data.references[id]) : []
  return <section className="reading-citations" aria-label="当前位置引用">
    <CitationHeading title="本节引用" section={section} count={data && section ? references.length : undefined}/>
    {error && <p className="reading-citation-empty" role="alert">{error} <button type="button" onClick={retry}>重新读取引用</button></p>}
    {data && section ? references.length ? <ol className="reading-citation-list" aria-label="本节引用">
      {references.map(({id, quotes}) => <ReferenceRow key={section.id + '/' + id} reference={data.references[id]} quotes={quotes} onLocate={onLocate}/>)}
    </ol> : <div className="reading-citation-empty">
      <p role="status">这一节没有已匹配的参考论文。</p>
      {nextSection && <button type="button" onClick={() => onNextSection(nextSection)}>前往 {nextSection.title}<ArrowRight size={13} aria-hidden="true"/></button>}
    </div> : !error && <p className="reading-citation-empty" role="status">{data ? '当前位置没有可识别的章节。' : job.has_reader ? '正在读取本节引用…' : '解析完成后显示本节引用。'}</p>}
  </section>
}
