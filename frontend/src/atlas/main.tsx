import { useCallback, useEffect, useMemo, useState, type MouseEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { BookOpen, ChevronRight, ListTree } from 'lucide-react'
import { NavigationBar, type Crumb } from '../explore/Shell'
import { pageTitle } from '../brand'
import { replaceLocation, urlFor, useLocation } from '../explore/data'
import '../explore/explore.css'
import './upstream/detail.css'
import './atlas.css'
import { TopicGraph, topicColor } from './TopicGraph'
import { closeDetails, showTopicDetails } from './details'
import { paperById, papers, parentById, resolveAtlasTopic, topicById, topics } from './catalog'

type Selection = { topicId: string | null, paperId?: string }

const recentPapers = [...papers].sort((a, b) => b.year - a.year || a.title.localeCompare(b.title, 'en')).slice(0, 3)

function treePath({topicId, paperId}: Selection): Crumb[] {
  const items: Crumb[] = [{label:'知识地图', href:'/'}, {label:'原版主题树', href:'/?view=tree'}]
  if (topicId) {
    const parent = topicById.get(parentById.get(topicId) ?? '')
    if (parent) items.push({label:parent.name_zh, href:urlFor('/', {view:'tree', topic:parent.id})})
    const topic = topicById.get(topicId)
    items.push({label:topic?.name_zh ?? '大语言模型综述', href:urlFor('/', {view:'tree', topic:topicId})})
    const paper = paperById.get(paperId ?? '')
    if (paper) items.push({label:paper.title})
  }
  const current = items[items.length - 1]
  return [...items.slice(0, -1), {label: current.label}]
}

function readSelection(href: string): Selection {
  const params = new URL(href).searchParams
  const paper = paperById.get(params.get('paper') ?? '')
  const topic = resolveAtlasTopic(params.get('topic'), paper)
  if (paper && topic && (topic === 'root' || paper.topics.some(id => id === topic || parentById.get(id) === topic))) {
    return { topicId: topic, paperId: paper.id }
  }
  return { topicId: topic === 'root' || (topic && topicById.has(topic)) ? topic : null }
}

function Atlas() {
  const href = useLocation()
  const selection = useMemo(() => readSelection(href), [href])
  const [overviewOpen, setOverviewOpen] = useState(false)
  const branch = parentById.get(selection.topicId ?? '') ?? selection.topicId
  const path = treePath(selection)
  const currentTitle = path.at(-1)?.label ?? '原版主题树'
  useEffect(() => { document.title = pageTitle(currentTitle) }, [currentTitle])
  useEffect(() => {
    const url = new URL(href)
    const topic = url.searchParams.get('topic')
    if (!selection.topicId || selection.topicId === topic || location.href !== href) return
    url.searchParams.set('topic', selection.topicId)
    replaceLocation(url.href)
  }, [href, selection.topicId])
  const select = useCallback((topicId: string | null, paperId?: string) => {
    const url = new URL(window.location.href)
    if (topicId) url.searchParams.set('topic', topicId)
    else url.searchParams.delete('topic')
    if (paperId) url.searchParams.set('paper', paperId)
    else url.searchParams.delete('paper')
    window.history.replaceState(null, '', url.href)
    window.dispatchEvent(new Event('kesearch:navigation'))
    setOverviewOpen(false)
  }, [])

  function followTreePath(event: MouseEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const link = (event.target as Element).closest<HTMLAnchorElement>('.ex-navigation-bar a[href]')
    if (!link || link.target) return
    const url = new URL(link.href)
    if (url.origin !== location.origin || url.pathname !== '/' || url.searchParams.get('view') !== 'tree') return
    event.preventDefault()
    if (url.href !== location.href) {
      window.history.pushState(null, '', url.href)
      window.dispatchEvent(new Event('kesearch:navigation'))
    }
    setOverviewOpen(false)
  }

  useEffect(() => {
    const { topicId, paperId } = selection
    if (!topicId) {
      closeDetails()
      return
    }
    showTopicDetails(topicId === 'root' ? null : topicId, () => {
      select(null)
      document.querySelector<HTMLElement>(`button[data-topic="${CSS.escape(topicId)}"]`)?.focus({ preventScroll: true })
    }, paperId)
  }, [selection, select])

  return <div className="atlas" onClick={followTreePath}>
    <NavigationBar items={path} back={path.at(-2)?.href} />
    <main className="atlas-main">
      <div className="atlas-workspace">
        <nav className="atlas-index" aria-label="主题目录">
          <h2><ListTree size={17} />主题目录</h2>
          <ul>{topics.map(topic => <li key={topic.id}>
            <button type="button" aria-current={branch === topic.id ? 'location' : undefined}
              onClick={() => select(topic.id)}><i aria-hidden="true" style={{backgroundColor: topicColor(topic.id)}}/>{topic.name_zh}<ChevronRight size={14} /></button>
          </li>)}</ul>
        </nav>
        <div className="atlas-mobile-tools">
          <select aria-label="主题目录" value={branch && topicById.has(branch) ? branch : ''}
            onChange={event => select(event.target.value || null)}>
            <option value="">主题目录</option>
            {topics.map(topic => <option key={topic.id} value={topic.id}>{topic.name_zh}</option>)}
          </select>
          {!selection.topicId && <button type="button" aria-expanded={overviewOpen} aria-controls="atlas-overview"
            onClick={() => setOverviewOpen(value => !value)}>馆藏概览</button>}
        </div>
        <section aria-label="交互式主题树" className="atlas-canvas">
          <h1>原版主题树</h1>
          <TopicGraph topicId={selection.topicId} onSelectTopic={select} />
        </section>
        {!selection.topicId && <aside id="atlas-overview" className="atlas-overview" aria-label="馆藏概览" data-open={overviewOpen}>
          <h2><BookOpen size={17}/>馆藏概览</h2>
          <dl>{[[topics.length, '一级主题'], [topicById.size - topics.length, '子主题'], [papers.length, '馆藏综述']].map(([count, label]) =>
            <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}</dl>
          <h3>近期综述</h3>
          <ul>{recentPapers.map(paper => <li key={paper.id}><button type="button" onClick={() => select(paper.topics[0] ?? 'root', paper.id)}>
            <small>{paper.year}</small>{paper.title}</button></li>)}</ul>
        </aside>}
        <aside id="details" aria-label="主题论文" hidden />
      </div>
    </main>
  </div>
}

createRoot(document.getElementById('root')!).render(<Atlas />)
