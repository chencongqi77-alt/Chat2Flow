import {useApi} from '../useApi'
import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flattenTopics, topicUrl, useLocation, type Taxonomy } from './data'
import { Directory, Link, LoadState, NavigationBar, useExplorePanels, type Crumb } from './Shell'
import AtlasMap from './AtlasMap'
import ExploreSplitters from './ExploreSplitters'
import './explore.css'

const loadDomain = () => import('./Domain')
const Domain = lazy(loadDomain)
const Workspace = lazy(() => import('./Papers').then(m => ({default: m.Workspace})))
const SearchPage = lazy(() => import('./Papers').then(m => ({default: m.SearchPage})))
function Explore() {
  const href = useLocation(), url = new URL(href)
  const catalog = useApi<Taxonomy>('/api/taxonomy')
  const {desktop, directoryOpen, setDirectoryOpen, sideOpen, onToggleSide} = useExplorePanels()
  const sideControls = {sideOpen, onToggleSide}
  const [highlightedTopic, setHighlightedTopic] = useState<string | null>(null)
  const byId = useMemo(() => flattenTopics(catalog.data?.topics ?? []), [catalog.data])
  const topicId = url.searchParams.get('topicId'), topic = byId.get(topicId ?? '')
  const q = url.searchParams.get('q')?.trim() ?? ''
  const root = byId.get(topic?.parentId ?? '')
  const isHome = !topicId && !q
  useEffect(() => { setHighlightedTopic(null) }, [href])
  const crumbs: Crumb[] = isHome ? [] : [{label:'知识地图', href:'/'}]
  if (q) crumbs.push({label:'搜索结果'})
  else if (topic) {
    if (root) crumbs.push({label:root.nameZh,href:topicUrl(root.id,topic.id)})
    crumbs.push({label:topic.nameZh})
  } else if (topicId && catalog.data) crumbs.push({label:'未知主题'})
  useEffect(() => {
    document.title = (q ? '搜索 · ' + q : topic?.nameZh ?? '全局知识地图') + ' · KESearch'
  }, [q, topic])
  return <div className="ex-app">
    <NavigationBar query={q} items={crumbs}
      back={isHome ? undefined : root ? topicUrl(root.id, topic?.id) : '/'}
      directory={desktop ? undefined : () => setDirectoryOpen(!directoryOpen)} directoryOpen={directoryOpen}/>
    {!catalog.data ? <LoadState {...catalog}/> : <div className="ex-layout" data-side-collapsed={!sideOpen}>
      {!desktop && directoryOpen && <button className="ex-dir-backdrop" tabIndex={-1} aria-label="关闭目录" onClick={() => setDirectoryOpen(false)}/>}
      {(desktop || directoryOpen) && <Directory roots={catalog.data.topics} selected={q ? undefined : topic?.id} home={isHome}
        expanded={directoryOpen} onToggle={() => setDirectoryOpen(!directoryOpen)}
        highlightedId={isHome ? highlightedTopic : null} onHighlight={isHome ? setHighlightedTopic : undefined}/>}
      <Suspense fallback={<p className="ex-state" role="status">正在打开视图…</p>}>
        {isHome ? <AtlasMap taxonomy={catalog.data} activeId={highlightedTopic} onHighlight={setHighlightedTopic} loadDomain={loadDomain} {...sideControls}/> : q ? <SearchPage url={url} topics={byId} {...sideControls}/> :
          topic ? topic.parentId ? <Workspace topic={topic} topics={byId} url={url} {...sideControls}/> : <Domain key={topic.id} topic={topic} roots={catalog.data.topics} url={url} {...sideControls}/> :
          <main className="ex-state"><h1>未找到该主题</h1><Link href="/">返回全局知识地图</Link></main>}
        {desktop && (isHome || q || topic) && <ExploreSplitters directoryOpen={directoryOpen} sideOpen={sideOpen}/>}
      </Suspense>
    </div>}
  </div>
}
createRoot(document.getElementById('root')!).render(<Explore/>)
