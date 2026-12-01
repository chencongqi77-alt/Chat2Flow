import {useApi} from '../useApi'
import { useLayoutEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { NavigationBar, type Crumb } from './Shell'
import { flattenTopics, topicUrl, urlFor, useLocation, type Paper, type Taxonomy } from './data'
import './explore.css'

function ReaderActions({archive}: {archive: boolean}) {
  const slot = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const actions = document.querySelector('.topbar .actions')
    const parent = actions?.parentNode
    if (!slot.current || !actions || !parent) return
    const brand = archive ? document.querySelector('.topbar .brand') : null
    if (brand) slot.current.appendChild(brand)
    slot.current.appendChild(actions)
    return () => {if (brand) parent.appendChild(brand); parent.appendChild(actions)}
  }, [archive])
  return <div className="ex-reader-actions" ref={slot}/>
}
function ReaderNavigation() {
  const url = new URL(useLocation())
  const surveyId = url.searchParams.get('surveyId') || ''
  const catalog = useApi<Taxonomy>(surveyId ? '/api/taxonomy' : null)
  const survey = useApi<Paper>(surveyId ? urlFor('/api/surveys/detail',{id:surveyId}) : null)
  const byId = flattenTopics(catalog.data?.topics ?? [])
  const assigned = survey.data?.topics.map(id => byId.get(id)).filter(topic => !!topic)
  const requested = byId.get(url.searchParams.get('topicId') || '')
  const belongs = requested && (!assigned || assigned.some(item => item.id === requested.id || item.parentId === requested.id))
  const leaf = belongs ? requested : assigned?.find(item => item.parentId) ?? assigned?.[0]
  const root = byId.get(leaf?.parentId || '')
  // The original tree's reader replaces its paper/topic parameters with a job ID.
  const legacy = url.searchParams.has('topic') && url.searchParams.has('paper')
    ? {topic:url.searchParams.get('topic'), paper:url.searchParams.get('paper')}
    : window.history.state?.atlasSelection
  const treeBack = !surveyId && legacy?.topic && legacy?.paper
    ? urlFor('/', {topic:legacy.topic, paper:legacy.paper}) : undefined
  const crumbs: Crumb[] = [{label:'知识地图',href:'/'}]
  if (treeBack) crumbs.push({label:'原版主题树', href:treeBack})
  const from = url.searchParams.get('from')
  const sourceTopic = from?.startsWith('/?') ? new URL(from, location.origin).searchParams.get('topicId') : null
  if (root) crumbs.push({label:root.nameZh, href:from && sourceTopic === root.id ? from : topicUrl(root.id,leaf?.id)})
  if (leaf) crumbs.push({label:leaf.nameZh, href:from && sourceTopic === leaf.id ? from : topicUrl(leaf.id)})
  crumbs.push({label:survey.data?.title || '综述精读'})
  return <div className="ex-reader-shell">
    <NavigationBar trailing={<ReaderActions archive={!surveyId}/>} items={crumbs}/>
  </div>
}
const target = document.getElementById('explore-reader-nav')
if (target) createRoot(target).render(<ReaderNavigation/>)
