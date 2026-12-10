import {useApi} from '../useApi'
import { lazy, Suspense, useEffect, useRef } from 'react'
import { ArrowRight, ArrowUpRight, ChevronLeft, ChevronRight, Network, Search, X } from 'lucide-react'
import { readerUrl, replaceLocation, topicUrl, urlFor, type Paper, type PaperPage, type SearchResult, type Topic } from './data'
import { Link, LoadState } from './Shell'
import SidePanel, { type SidePanelControls } from './SidePanel'
import TopicOverview from './TopicOverview'
import './topic-panels.css'
const References = lazy(() => import('../atlas/ReferencesPanel'))

function localLink(url: URL, values: Record<string, string | number | undefined>) {
  const next = new URL(url)
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === '') next.searchParams.delete(key)
    else next.searchParams.set(key, String(value))
  }
  return next.pathname + next.search
}
function Pager({result, url}: {result: PaperPage; url: URL}) {
  const pages = Math.ceil(result.total / result.size)
  if (pages <= 1 && result.page === 1) return null
  return <nav className="ex-pager" aria-label="文献分页">
    {result.page > 1 && <Link href={localLink(url,{page:result.page - 1})}><ChevronLeft size={15}/>上一页</Link>}
    <span>第 {result.page} 页 · 共 {pages} 页</span>
    {result.page < pages && <Link href={localLink(url,{page:result.page + 1})}>下一页<ChevronRight size={15}/></Link>}
  </nav>
}
function ReferenceDialog({id, url, paper}: {id: string; url: URL; paper?: Paper}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const closeHref = localLink(url, {references: undefined})
  useEffect(() => { const item = dialog.current; item?.showModal(); return () => item?.close() }, [])
  function close() {
    if (history.state?.referenceSource === closeHref) history.back()
    else replaceLocation(closeHref)
  }
  function locate(page: number, _blockIndex?: number, jobId?: string) {
    const next = new URL(readerUrl(paper ?? {id}, url.searchParams.get('topicId') ?? '', closeHref), location.origin)
    if (jobId) next.searchParams.set('job', jobId)
    next.searchParams.set('tab','pdf')
    next.searchParams.set('page', String(page))
    location.assign(next)
  }
  return <dialog className="ex-reference-dialog" ref={dialog} onCancel={e => {e.preventDefault(); close()}}>
    <header><div><span>References</span><h2>{paper?.title || '综述引用图谱'}</h2></div><button autoFocus onClick={close} aria-label="关闭引用图谱"><X size={19}/></button></header>
    <Suspense fallback={<p>正在打开引用图谱…</p>}><References paperId={id} onLocate={locate}/></Suspense>
  </dialog>
}
function openReferences(url: URL, id: string) {
  const target = localLink(url, {references:id})
  window.history.pushState({referenceSource: url.pathname + url.search}, '', target)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

const publicationStatus = {
  preprint: '预印本',
  author_reported: '作者报告 · 待核验',
  publisher_unverified: '出版信息待核验',
  publisher_mismatch: '出版链接不匹配',
  publisher_verified: '出版方已核验',
}

function PaperSources({paper}: {paper: Paper}) {
  const evidence = paper.sourceEvidence
  if (!evidence) return /^https?:\/\//i.test(paper.url) ?
    <a className="ex-source" href={paper.url} target="_blank" rel="noreferrer">出版来源<ArrowUpRight size={12}/></a> : null
  const {arxivId, published, publication, sourceUrl, publicVersionDate, yearBasis} = evidence
  const publisher = publication.status === 'publisher_verified' ? publication.url : null
  const status = publication.status === 'preprint' && !arxivId ? '公开稿' : publicationStatus[publication.status]
  const publicationNote = yearBasis === 'publication'
    ? [publication.claim, publication.published, publicVersionDate
      ? '已知公开版本 ' + publicVersionDate : '最早公开时间未确认'].filter(Boolean).join(' · ')
    : publication.claim
  return <>
    {arxivId ? <a className="ex-source" href={'https://arxiv.org/abs/' + arxivId} target="_blank" rel="noreferrer"
      title={published ? 'arXiv 首次提交 ' + published : undefined}>arXiv<ArrowUpRight size={12}/></a>
      : sourceUrl && sourceUrl !== publisher && <a className="ex-source" href={sourceUrl} target="_blank" rel="noreferrer"
        title={publicVersionDate ? '公开版本 ' + publicVersionDate : undefined}>题录来源<ArrowUpRight size={12}/></a>}
    {publisher ? <a className="ex-source" href={publisher} target="_blank" rel="noreferrer"
      title={publicationNote}>{status}<ArrowUpRight size={12}/></a> : <span title={publication.claim}>{status}</span>}
  </>
}

function PaperRow({paper, topic, topics, url}: {paper:Paper; topic?:Topic; topics: Map<string, Topic>; url:URL}) {
  const paths = paper.topics.map(id => topics.get(id)).filter((t): t is Topic => !!t)
  const selected = topic ?? paths.find(t => t.parentId) ?? paths[0]
  const rowId = 'paper-' + encodeURIComponent(paper.id)
  const source = url.pathname + url.search + '#' + rowId
  const href = readerUrl(paper, selected?.id ?? '', source)
  const sourceOnly = href === paper.url
  const heading = <h3><a href={href} target={sourceOnly ? '_blank' : undefined} rel={sourceOnly ? 'noreferrer' : undefined}>{paper.title}</a></h3>
  if (topic) return <article className="ex-paper-row" id={rowId}>
    {heading}
    {(paper.sourceEvidence || /^https?:\/\//i.test(paper.url)) && <div className="ex-paper-meta"><PaperSources paper={paper}/></div>}
  </article>
  return <article className="ex-paper-row" id={rowId}>
    <div>{heading}
      <div className="ex-paper-meta"><span>{paper.year || '年份未知'}</span>
        {paths.map(t => <Link key={t.id} href={topicUrl(t.id)}>{t.parentId ? topics.get(t.parentId)?.nameZh + ' / ' : ''}{t.nameZh}</Link>)}
        <PaperSources paper={paper}/>
        {!sourceOnly && <button type="button" className="ex-source" onClick={() => openReferences(url,paper.id)}><Network size={13}/>引用图谱</button>}
      </div>
    </div>
    {sourceOnly ? <a href={href} className="ex-paper-open" target="_blank" rel="noreferrer" aria-label={'查看原文来源 ' + paper.title}><ArrowUpRight size={17}/></a>
      : <a href={href} className="ex-paper-open" aria-label={'阅读 ' + paper.title}><ArrowRight size={17}/></a>}
  </article>
}
export function SearchPage({url, topics, ...side}: SidePanelControls & {url: URL; topics: Map<string, Topic>}) {
  const q = url.searchParams.get('q')?.trim() ?? ''
  const search = useApi<SearchResult>(urlFor('/api/search', {q}))
  const page = Number(url.searchParams.get('page') || '1')
  const laterPage = useApi<PaperPage>(page === 1 ? null : urlFor('/api/surveys',{q, page, size:15}))
  const papers = page === 1 ? {...search, data: search.data && {items:search.data.papers,total:search.data.totalPapers,page:1,size:15,years:[]}} : laterPage
  useEffect(() => {
    if (papers.data && url.hash.startsWith('#paper-')) document.getElementById(url.hash.slice(1))?.scrollIntoView({block:'center'})
  }, [search.data,laterPage.data,url.hash])
  const refId = url.searchParams.get('references')
  return <main className="ex-workspace ex-search-page">
    <div className="ex-main-pane">
      <header className="ex-title"><div className="ex-category"><Search size={15}/>全馆检索</div><h1>“{q}”的搜索结果</h1></header>
      <section className="ex-paper-results">
        <div className="ex-caption"><h2>相关综述</h2>{papers.data && <span>{papers.data.total} 篇</span>}</div>
        {!papers.data ? <LoadState {...papers}/> : <>{papers.data.items.map(paper => <PaperRow key={paper.id} paper={paper} url={url} topics={topics}/>)}
          {!papers.data.items.length && <p className="ex-state">没有匹配的综述。可尝试题名、DOI 或 arXiv 编号。</p>}
          <Pager result={papers.data} url={url}/></>}
      </section>
    </div>
    <SidePanel {...side} className="ex-search-topics" title="相关主题" icon={Network}
      count={search.data && search.data.topics.length + ' 个'}>
      {!search.data ? <LoadState {...search}/> : search.data.topics.length ? <ul>{search.data.topics.map(t =>
        <li key={t.id}><Link href={topicUrl(t.id)}>
          <span>{t.parentId && <small>{topics.get(t.parentId)?.nameZh}</small>}{t.nameZh}</span><ChevronRight size={14}/>
        </Link></li>)}</ul> : <p>没有匹配的主题。</p>}
    </SidePanel>
    {refId && <ReferenceDialog id={refId} url={url} paper={papers.data?.items.find(t => t.id === refId)}/>}
  </main>
}

const leafLabelFilters = new Map([
  ['interpretability', {id:'mechanistic-interpretability', name:'机制可解释性'}],
  ['multimodal-modeling-fusion', {id:'omni-modal', name:'全模态'}],
])

export function Workspace({topic, url, topics, ...side}: SidePanelControls & {topic: Topic; url: URL; topics: Map<string,Topic>}) {
  const page = url.searchParams.get('page') || '1'
  const filter = leafLabelFilters.get(topic.id)
  const label = filter && url.searchParams.get('label') === filter.id ? filter.id : undefined
  const api = useApi<PaperPage>(urlFor('/api/surveys', {topicId: topic.id, page, size:15, label}))
  const groups = new Map<string, Paper[]>()
  for (const paper of api.data?.items ?? []) {
    const key = String(paper.year || '年份未知')
    const group = groups.get(key)
    if (group) group.push(paper); else groups.set(key,[paper])
  }
  useEffect(() => {
    if (api.data && url.hash.startsWith('#paper-')) document.getElementById(url.hash.slice(1))?.scrollIntoView({block:'center'})
  }, [api.data, url.hash])
  const refId = url.searchParams.get('references')
  return <main className="ex-workspace ex-topic-papers">
    <div className="ex-main-pane">
      <header className="ex-title"><div className="ex-category">{topic.name}</div><h1>{topic.nameZh}</h1></header>
      <div className="ex-paper-results">
        {(api.data || filter) && <div className="ex-caption"><h2>发表时间轴</h2>
          {filter && <nav className="ex-paper-filters" aria-label="综述标签筛选">
            <Link href={localLink(url,{label:undefined,page:undefined,references:undefined})}
              aria-current={label ? undefined : 'page'}>全部</Link>
            <Link href={localLink(url,{label:filter.id,page:undefined,references:undefined})}
              aria-current={label ? 'page' : undefined}>{filter.name}</Link>
          </nav>}
        </div>}
        {!api.data ? <LoadState {...api}/> : <>
          {[...groups].map(([label, list]) => <section key={label} className="ex-year-block"><div className="ex-year-label">{label}</div><div>{list.map(paper => <PaperRow key={paper.id} paper={paper} topic={topic} topics={topics} url={url}/>)}</div></section>)}
          {!groups.size && <p className="ex-state">{api.data.total ? '这一页暂无综述。' : label ? '该标签暂无收录综述。' : '该专题暂无收录综述。'}</p>}
          <Pager result={api.data} url={url}/>
        </>}
      </div>
    </div>
    <TopicOverview returnHref={url.pathname + url.search} topic={topic} publication={api.data} filtered={Boolean(label)} {...side}/>
    {refId && <ReferenceDialog id={refId} url={url} paper={api.data?.items.find(t => t.id === refId)}/>}
  </main>
}
