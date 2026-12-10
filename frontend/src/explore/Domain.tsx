import {useApi} from '../useApi'
import { ArrowUpRight, ChevronRight, Layers } from 'lucide-react'
import { introductions } from '../atlas/upstream/introductions.js'
import { replaceLocation, topicUrl, type Paper, type Topic } from './data'
import { Link, LoadState } from './Shell'
import SidePanel, { type SidePanelControls } from './SidePanel'
import CitationTabs, {SurveyPreview} from './CitationTabs'
import TopicTreeMap from './TopicTreeMap'
import './topic-panels.css'

export default function Domain({topic, roots, url, ...side}: SidePanelControls & {topic: Topic; roots: Topic[]; url: URL}) {
  const focus = url.searchParams.get('focus')
  const expanded = topic.children.find(child => child.id === focus)
  const selected = expanded ?? topic
  const papers = useApi<Paper[]>('/api/topics/' + encodeURIComponent(selected.id) + '/surveys')
  const returnHref = topicUrl(topic.id, expanded?.id)

  function toggleBranch(childId: string) {
    replaceLocation(topicUrl(topic.id, childId === expanded?.id ? undefined : childId))
  }

  return <TopicTreeMap roots={roots} topic={topic} expandedId={expanded?.id ?? null} onToggleTopic={toggleBranch}
    papers={expanded ? papers.data : undefined} returnHref={returnHref} error={papers.error} onRetry={papers.retry}>
    <SidePanel key={selected.id} {...side} className="ex-domain-preview" label="主题说明与综述预览" title="主题速览" icon={Layers}
      railAction={expanded && <Link href={topicUrl(expanded.id)} aria-label="进入专题工作台" title="进入专题工作台"><ArrowUpRight size={17}/></Link>}>
      <h3>{selected.nameZh}</h3>{introductions[selected.id] && <p>{introductions[selected.id]}</p>}
      <div className="ex-preview-meta">
        <span className="ex-preview-count">{papers.data?.length ?? selected.paperCount} 篇馆藏综述</span>
        {expanded && <Link className="ex-action" href={topicUrl(expanded.id)}>进入专题工作台 <ChevronRight size={14}/></Link>}
      </div>
      <CitationTabs topicId={selected.id} returnHref={returnHref}>
        {papers.data ? <SurveyPreview papers={papers.data} returnHref={returnHref}
          topicFor={paper => expanded?.id ?? topic.children.find(t => paper.topics.includes(t.id))?.id ?? topic.id}/>
          : <LoadState {...papers}/>}
      </CitationTabs>
    </SidePanel>
  </TopicTreeMap>
}
