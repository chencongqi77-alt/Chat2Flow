import {useId, useRef, useState, type ReactNode} from 'react'
import {ArrowUpRight, ChevronDown} from 'lucide-react'
import {sourceLinks} from '../reading/ReferenceLinks'
import {useApi} from '../useApi'
import {readerUrl, urlFor, type Paper, type PaperPage} from './data'
import {LoadState} from './Shell'
import './citation-tabs.css'

type RankedWork = {id: string; title: string; url?: string | null; surveyCount: number}
type Survey = Pick<Paper, 'id' | 'title' | 'pdf' | 'url' | 'year'>
type Scope = {topicId?: string; returnHref: string}

export function SurveyPreview<T extends Survey>({papers, topicFor, returnHref}: {
  papers: T[]; topicFor: (paper: T) => string; returnHref: string
}) {
  return papers.length ? <ul className="ex-survey-preview">{papers.map(paper =>
    <li key={paper.id}><span>{paper.year}</span>
      <a href={readerUrl(paper, topicFor(paper), returnHref)}>{paper.title}<ArrowUpRight size={13}/></a>
    </li>)}</ul> : <p className="ex-state">该范围暂无收录综述。</p>
}

function GlobalPreview() {
  const page = useApi<PaperPage>('/api/surveys')
  return page.data ? <SurveyPreview papers={page.data.items} topicFor={() => ''} returnHref="/"/> : <LoadState {...page}/>
}

function CitingSurveys({id, topicId, returnHref}: Scope & {id: string}) {
  const surveys = useApi<Survey[]>(urlFor('/api/catalog/citations/' + encodeURIComponent(id) + '/surveys', {topicId}))
  if (!surveys.data) return <LoadState {...surveys} label="正在读取引用综述…"/>
  return <ul className="ex-citing-surveys">{surveys.data.map(p =>
    <li key={p.id}><a href={readerUrl(p, topicId ?? '', returnHref)}>{p.title}<ArrowUpRight size={12}/></a></li>)}</ul>
}

function Ranking({topicId, returnHref}: Scope) {
  const result = useApi<RankedWork[]>(urlFor('/api/catalog/citations', {topicId}))
  const [open, setOpen] = useState<string | null>(null)
  if (!result.data) return <LoadState {...result} label="正在读取高频引用文献…"/>
  if (!result.data.length) return <p className="ex-state">该范围暂无公开引用记录。</p>
  return <ol className="ex-citation-ranking">{result.data.map(work => {
    const [link] = sourceLinks(work)
    return <li key={work.id}>
      <a className="ex-cited-title" href={link.href} target="_blank" rel="noreferrer" title={link.label}>
        {work.title}<ArrowUpRight size={13} aria-hidden="true"/>
        {link.label === '按题名检索' && <small>按题名检索</small>}
      </a>
      <button type="button" aria-expanded={open === work.id} onClick={() => setOpen(open === work.id ? null : work.id)}>
        <small>{work.surveyCount} 篇{topicId ? '本主题' : '馆藏'}综述引用 <ChevronDown size={13}/></small>
      </button>
      {open === work.id && <CitingSurveys id={work.id} topicId={topicId} returnHref={returnHref}/>}
    </li>
  })}</ol>
}

const tabs = ['综述预览', '高频引用文献'] as const
export default function CitationTabs({topicId, returnHref, children}: Scope & {children?: ReactNode}) {
  const id = useId()
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const [active, setActive] = useState(() => {
    try { return sessionStorage.getItem('chat2flow.catalog.preview') === 'citations' ? 1 : 0 }
    catch { return 0 }
  })
  function select(index: number) {
    setActive(index)
    try { sessionStorage.setItem('chat2flow.catalog.preview', index ? 'citations' : 'surveys') } catch { /* optional preference */ }
  }
  return <div className="ex-citation-tabs">
    <div role="tablist" aria-label="馆藏文献">{tabs.map((label, i) =>
      <button key={label} ref={el => {buttons.current[i] = el}} type="button" role="tab" id={id+'-tab-'+i}
        aria-selected={active === i} aria-controls={id+'-panel-'+i} tabIndex={active === i ? 0 : -1}
        onClick={() => select(i)} onKeyDown={event => {
          const index = {ArrowRight:1-i, ArrowLeft:1-i, Home:0, End:1}[event.key]
          if (index === undefined) return
          event.preventDefault()
          select(index)
          buttons.current[index]?.focus()
        }}>{label}</button>)}</div>
    {tabs.map((label, i) => <div key={label} role="tabpanel" id={id+'-panel-'+i} aria-labelledby={id+'-tab-'+i} hidden={active !== i}>
      {active === i && (i === 0 ? children ?? <GlobalPreview/> : <Ranking key={topicId ?? ''} topicId={topicId} returnHref={returnHref}/>)}
    </div>)}
  </div>
}
