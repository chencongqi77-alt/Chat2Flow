import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, BookOpen, ChevronRight, Layers } from 'lucide-react'
import { useApi } from '../useApi'
import { replaceLocation, type Topic } from '../explore/data'
import SidePanel, { type SidePanelControls } from '../explore/SidePanel'
import TopicTreeMap from '../explore/TopicTreeMap'
import { PERSONAL_WORKBENCHES_API, workbenchUrl, type PersonalWorkbenchDetail, type WorkbenchPaper, type WorkbenchPaperPreview } from './types'

function articleUrl(value: string) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    if (url.hostname === 'arxiv.org' && url.pathname.startsWith('/pdf/')) {
      url.pathname = '/abs/' + url.pathname.slice(5).replace(/\.pdf$/i, '')
    }
    if (url.hostname === 'openreview.net' && url.pathname === '/pdf') url.pathname = '/forum'
    if (/\.pdf(?:\/|$)|\/(?:pdf|download)(?:\/|$)/i.test(url.pathname)) return null
    return url.href
  } catch {
    return null
  }
}

function PaperPreview({workbenchId, paper, desktop}: {workbenchId: string; paper: WorkbenchPaper; desktop: boolean}) {
  const section = useRef<HTMLElement>(null)
  const previewPath = PERSONAL_WORKBENCHES_API + '/' + encodeURIComponent(workbenchId) + '/papers/'
    + encodeURIComponent(paper.id) + '/preview'
  const {data, error, retry} = useApi<WorkbenchPaperPreview>(paper.summary ? null : previewPath)
  const summary = paper.summary || data?.summary
  const year = paper.year || data?.year
  const authors = paper.authors || data?.authors
  const venue = paper.venue || data?.venue
  const source = articleUrl(paper.url)

  useEffect(() => {
    if (desktop) section.current?.closest('aside')?.scrollTo(0, 0)
    else section.current?.scrollIntoView({block: 'start'})
  }, [paper.id, desktop])

  return <section ref={section} className="ex-workbench-paper">
    <h3>{paper.title}</h3>
    {(year || authors || venue) ? <dl>
      {year ? <div><dt>年份</dt><dd>{year}</dd></div> : null}
      {authors && <div><dt>作者</dt><dd>{authors}</dd></div>}
      {venue && <div><dt>发表来源</dt><dd>{venue}</dd></div>}
    </dl> : null}
    <h4>摘要</h4>
    {summary ? <p>{summary}</p> : error ? <div className="ex-workbench-preview-error" role="status">
      <p>暂时无法取得摘要。</p><button type="button" onClick={retry}>重试</button>
    </div> : !data ? <p role="status">正在读取摘要…</p> : <p>来源暂未提供可用摘要。</p>}
    {source && <a href={source} className="ex-workbench-source" target="_blank" rel="noreferrer">
      论文来源 <ArrowUpRight size={14} aria-hidden="true"/>
    </a>}
  </section>
}

type Props = SidePanelControls & {
  workbench: PersonalWorkbenchDetail
  topic: Topic
  child?: Topic
  showSide: () => void
  desktop: boolean
}

export default function WorkbenchTopic({workbench, topic, child, showSide, desktop, sideOpen, onToggleSide}: Props) {
  const [selected, setSelected] = useState<{paper: string; topic: string}>()
  const current = child ?? topic
  const selectedPaperId = selected?.topic === current.id ? selected.paper : undefined
  const papers = useMemo(() => {
    const ids = new Set([current.id, ...current.children.map(item => item.id)])
    return workbench.papers.filter(paper => paper.topics.some(id => ids.has(id)))
  }, [current, workbench.papers])
  const paper = papers.find(entry => entry.id === selectedPaperId)

  const toggleBranch = useCallback((id: string) => {
    setSelected(undefined)
    replaceLocation(workbenchUrl(workbench.id, topic.id, id === child?.id ? undefined : id))
  }, [workbench.id, topic.id, child?.id])

  const selectPaper = useCallback((id: string) => {
    setSelected({paper: id, topic: current.id})
    showSide()
  }, [current.id, showSide])

  const graphBranch = child ?? (topic.children.length === 0 ? topic : undefined)
  return <TopicTreeMap roots={workbench.topics} topic={topic} category="工作台主题" expandedId={graphBranch?.id ?? null}
    papers={graphBranch ? papers : undefined} onToggleTopic={toggleBranch} selectedPaperId={selectedPaperId} onSelectPaper={selectPaper}>
    <SidePanel className="ex-workbench-inspector" title={paper ? '综述预览' : '主题速览'} icon={paper ? BookOpen : Layers}
      sideOpen={sideOpen} onToggleSide={onToggleSide}>
      {paper ? <PaperPreview key={paper.id} workbenchId={workbench.id} paper={paper} desktop={desktop}/> : <div className="ex-workbench-information">
        <h3>{current.nameZh}</h3>
        <p>{papers.length} 篇综述</p>
      </div>}
      <div className="ex-caption"><h2><BookOpen size={16} aria-hidden="true"/>综述列表</h2></div>
      {papers.length ? <ul className="ex-workbench-paper-list">{papers.map(entry => <li key={entry.id}>
        <button type="button" aria-current={entry.id === paper?.id ? 'true' : undefined} onClick={() => selectPaper(entry.id)}>
          <span>{entry.title}</span><ChevronRight size={15} aria-hidden="true"/>
          {entry.year > 0 && <small>{entry.year}</small>}
        </button>
      </li>)}</ul> : <div className="ex-workbench-information"><p>该主题暂无综述。</p></div>}
    </SidePanel>
  </TopicTreeMap>
}
