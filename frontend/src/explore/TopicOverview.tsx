import { BookOpen } from 'lucide-react'
import { introductions } from '../atlas/upstream/introductions.js'
import type { PaperPage, Topic } from './data'
import CitationTabs from './CitationTabs'
import SidePanel, { type SidePanelControls } from './SidePanel'

type TopicOverviewProps = SidePanelControls & {
  topic: Topic
  publication?: PaperPage | null
  filtered?: boolean
  returnHref: string
}

export default function TopicOverview({topic, publication, filtered, returnHref, ...side}: TopicOverviewProps) {
  const counts = new Map<number, number>()
  for (const {year, count} of publication?.years ?? []) {
    if (year > 0 && count > 0) counts.set(year, count)
  }
  const firstYear = Math.min(...counts.keys())
  const lastYear = Math.max(...counts.keys())
  const peak = Math.max(...counts.values())
  const datedCount = Array.from(counts.values()).reduce((sum, count) => sum + count, 0)
  const unknownCount = (publication?.total ?? 0) - datedCount
  const introduction = introductions[topic.id]

  return <SidePanel {...side} className="ex-topic-overview" title="专题简介" icon={BookOpen}>
    {introduction && <p className="ex-topic-intro">{introduction}</p>}
    <CitationTabs topicId={topic.id} returnHref={returnHref}>
      <dl className="ex-topic-stats">
        <div><dt>{filtered ? '筛选结果' : '收录综述'}</dt><dd>{publication?.total ?? (filtered ? '—' : topic.paperCount)}</dd></div>
        <div><dt>覆盖年份</dt><dd>{publication ? counts.size : '—'}</dd></div>
      </dl>
      {publication && <figure className="ex-publication-trend" aria-labelledby="ex-publication-trend-title">
        <figcaption id="ex-publication-trend-title">综述发表趋势</figcaption>
        {counts.size > 0 ? <>
          <div className="ex-publication-scroll">
            <ol className="ex-publication-years" aria-label="各年发表篇数">
              {Array.from({length: lastYear - firstYear + 1}, (_, index) => {
                const year = firstYear + index
                const count = counts.get(year) ?? 0
                return <li key={year} aria-label={`${year} 年，${count} 篇`}>
                  <div className="ex-publication-track" aria-hidden="true">
                    <div className="ex-publication-bar" style={{height: `${count / peak * 100}%`}}>
                      <span>{count}</span>
                    </div>
                  </div>
                  <span className="ex-publication-year" aria-hidden="true">{year}</span>
                </li>
              })}
            </ol>
          </div>
          {unknownCount > 0 && <p className="ex-publication-note">另有 {unknownCount} 篇未标明年份。</p>}
        </> : <p className="ex-publication-note">{publication.total ? '馆藏综述暂未标明发表年份。' : '暂无发表记录。'}</p>}
      </figure>}
    </CitationTabs>
  </SidePanel>
}
