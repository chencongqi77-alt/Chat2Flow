import type { ComponentProps, CSSProperties, ReactNode } from 'react'
import { colorOf, type Topic } from './data'
import LocalTopicTree from './LocalTopicTree'

type Props = ComponentProps<typeof LocalTopicTree> & {
  roots: Topic[]
  category?: string
  children: ReactNode
}

export default function TopicTreeMap({roots, category, children, ...tree}: Props) {
  const {topic} = tree
  return <div className="ex-workspace ex-domain" style={{'--ex-topic':colorOf(topic, roots)} as CSSProperties}>
    <main className="ex-main-pane ex-map-card" aria-labelledby="domain-map-title">
      <header className="ex-title">
        <div className="ex-category"><i/>{category ?? topic.name}</div>
        <h1 id="domain-map-title" title={topic.nameZh}>{topic.nameZh}</h1>
      </header>
      <section className="ex-tree-section" aria-label="局部分类树">
        <LocalTopicTree {...tree}/>
      </section>
    </main>
    {children}
  </div>
}
