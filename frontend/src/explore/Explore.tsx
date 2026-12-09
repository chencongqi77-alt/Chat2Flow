import {readTaxonomy} from '../explore/taxonomy'
import {useApi} from '../useApi'
import {pageTitle} from '../brand'
import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { flattenTopics, replaceLocation, resolveTopicId, topicUrl, useLocation, type Taxonomy } from './data'
import { Link, LoadState, NavigationBar, useExplorePanels, type Crumb } from './Shell'
import AtlasMap from './AtlasMap'
import ExploreLayout from './ExploreLayout'
import './explore.css'

const loadDomain = () => import('./Domain')
const Domain = lazy(loadDomain)
const Workspace = lazy(() => import('./Papers').then(m => ({default: m.Workspace})))
const SearchPage = lazy(() => import('./Papers').then(m => ({default: m.SearchPage})))
const AccountPage = lazy(() => import('../account/AccountPage'))
const PersonalWorkbench = lazy(() => import('../workbench/PersonalWorkbench'))
export default function Explore() {
  const url = new URL(useLocation())
  const workbenchId = url.pathname.match(/^\/workbenches\/([^/]+)\/?$/)?.[1] || url.searchParams.get('workbench')
  if (workbenchId) return <Suspense fallback={<p className="ex-state" role="status">正在打开工作台…</p>}>
    <PersonalWorkbench key={workbenchId} id={workbenchId} url={url}/>
  </Suspense>
  if (/^\/account\/?$/.test(url.pathname) || url.searchParams.has('account')) return <Suspense fallback={<p role="status">正在打开个人中心…</p>}><AccountPage/></Suspense>
  return <Catalog url={url}/>
}
function Catalog({url: requestedUrl}:{url:URL}) {
  const href = requestedUrl.href
  const catalog = useApi<Taxonomy>('/api/taxonomy',0,readTaxonomy)
  const panels = useExplorePanels()
  const {desktop, directoryOpen, setDirectoryOpen, sideOpen, onToggleSide} = panels
  const sideControls = {sideOpen, onToggleSide}
  const [highlightedTopic, setHighlightedTopic] = useState<string | null>(null)
  const byId = useMemo(() => flattenTopics(catalog.data?.topics ?? []), [catalog.data])
  const requestedTopic = requestedUrl.searchParams.get('topicId')
  const requestedFocus = requestedUrl.searchParams.get('focus')
  const aliases = catalog.data?.aliases
  const topicId = resolveTopicId(requestedTopic, aliases)
  const focus = resolveTopicId(requestedFocus, aliases)
  const url = new URL(href)
  if (topicId !== null && topicId !== requestedTopic) url.searchParams.set('topicId', topicId)
  if (focus !== null && focus !== requestedFocus) {
    if (focus === topicId) url.searchParams.delete('focus')
    else url.searchParams.set('focus', focus)
  }
  const canonicalHref = url.href
  useEffect(() => {
    if (canonicalHref !== href && location.href === href) replaceLocation(canonicalHref)
  }, [canonicalHref, href])
  const topic = byId.get(topicId ?? '')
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
    document.title = pageTitle(q ? '搜索 · ' + q : topic?.nameZh ?? '全局知识地图')
  }, [q, topic])
  return <div className="ex-app">
    <NavigationBar query={q} items={crumbs}
      back={isHome ? undefined : root ? topicUrl(root.id, topic?.id) : '/'}
      directory={desktop ? undefined : () => setDirectoryOpen(!directoryOpen)} directoryOpen={directoryOpen}/>
    {!catalog.data ? <LoadState {...catalog}/> : <ExploreLayout panels={panels} splitters={Boolean(isHome || q || topic)} directory={{
      roots: catalog.data.topics,
      selected: q ? undefined : topic?.id,
      home: isHome,
      highlightedId: isHome ? highlightedTopic : null,
      onHighlight: isHome ? setHighlightedTopic : undefined,
    }}>
      {isHome ? <AtlasMap taxonomy={catalog.data} activeId={highlightedTopic} onHighlight={setHighlightedTopic} loadDomain={loadDomain} {...sideControls}/> : q ? <SearchPage url={url} topics={byId} {...sideControls}/> :
        topic ? topic.parentId ? <Workspace topic={topic} topics={byId} url={url} {...sideControls}/> : <Domain key={topic.id} topic={topic} roots={catalog.data.topics} url={url} {...sideControls}/> :
        <main className="ex-state"><h1>未找到该主题</h1><Link href="/">返回全局知识地图</Link></main>}
    </ExploreLayout>}
  </div>
}
