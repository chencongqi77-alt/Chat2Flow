import {useApi} from '../useApi'
import { ArrowUpRight, BookOpen, ChevronRight, Layers } from 'lucide-react'
import { introductions } from '../atlas/upstream/introductions.js'
import { readerUrl, replaceLocation, topicUrl, type Paper, type Topic } from './data'
import { Link, LoadState } from './Shell'
import SidePanel, { type SidePanelControls } from './SidePanel'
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
      <div className="ex-caption ex-preview-heading"><h2><BookOpen size={16}/>综述预览</h2></div>
      {!papers.data ? <LoadState {...papers}/> : papers.data.length ? <ul>{papers.data.map(paper => {
        const child = expanded ?? topic.children.find(t => paper.topics.includes(t.id)) ?? topic
        return <li key={paper.id}><span>{paper.year}</span><a href={readerUrl(paper, child.id, returnHref)}>{paper.title}<ArrowUpRight size={13}/></a></li>
      })}</ul> : <p>该主题暂无收录综述。</p>}
    </SidePanel>
  </TopicTreeMap>
}
