import { useSyncExternalStore } from 'react'

export type Topic = {
  id: string; name: string; nameZh: string; number: string
  parentId: string | null; paperCount: number; directCount: number; children: Topic[]
}
export type TopicAliases = Record<string, string>
export type Taxonomy = { totalPapers: number; topics: Topic[]; aliases?: TopicAliases }
type SourceEvidence = {
  arxivId?: string; published?: string; updated?: string; doi?: string; sourceUrl?: string
  yearBasis?: 'arxiv_submission' | 'public_version' | 'publication'; publicVersionDate?: string
  access?: 'open_pdf' | 'source_only'
  publication: {status: 'publisher_verified' | 'publisher_unverified' | 'publisher_mismatch' | 'author_reported' | 'preprint'; claim: string; url?: string; published?: string}
}
export type Paper = { id: string; title: string; year: number; url: string; pdf: string; topics: string[]; labels?: string[]; sourceEvidence?: SourceEvidence }
export type PaperPage = { items: Paper[]; total: number; page: number; size: number; years: {year: number; count: number}[] }
export type SearchResult = { topics: Topic[]; papers: Paper[]; totalPapers: number }

// ColorBrewer Set3 in SurveyLibrary's published taxonomy order.
export const topicColors = ['#8dd3c7', '#ffffb3', '#bebada', '#fb8072', '#80b1d3', '#fdb462', '#b3de69', '#fccde5', '#d9d9d9', '#bc80bd', '#ccebc5', '#ffed6f']
export function colorOf(topic: Topic, roots: Topic[]) {
  const index = roots.findIndex(item => item.id === (topic.parentId || topic.id))
  return topicColors[index % topicColors.length] ?? '#d9d9d9'
}
export function flattenTopics(roots: Topic[]) {
  return new Map(roots.flatMap(root => [root, ...root.children]).map(topic => [topic.id, topic]))
}
export function resolveTopicId(id: string | null, aliases?: TopicAliases) {
  return id !== null && aliases && Object.hasOwn(aliases, id) ? aliases[id] : id
}

export function urlFor(path: string, values: Record<string, string | number | null | undefined>) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value))
  }
  return path + (search.size ? '?' + search : '')
}
export const topicUrl = (id: string, focus?: string) => urlFor('/', {topicId: id, focus})
export function readerUrl(paper: Pick<Paper, 'id'> & Partial<Pick<Paper, 'pdf' | 'url'>>, topic: string, from: string) {
  if (paper.pdf === '' && paper.url && /^https:\/\//i.test(paper.url)) return paper.url
  return urlFor('/reader.html', {surveyId: paper.id, topicId: topic, from})
}
function subscribe(onChange: () => void) {
  window.addEventListener('popstate', onChange)
  window.addEventListener('kesearch:navigation', onChange)
  return () => {
    window.removeEventListener('popstate', onChange)
    window.removeEventListener('kesearch:navigation', onChange)
  }
}
export function useLocation() {
  return useSyncExternalStore(subscribe, () => window.location.href)
}
export function replaceLocation(href: string) {
  window.history.replaceState(window.history.state, '', href)
  window.dispatchEvent(new Event('kesearch:navigation'))
}
export function navigate(href: string) {
  if (window.location.pathname !== '/' || document.querySelector('.atlas')) { window.location.assign(href); return }
  if (new URL(href, location.href).href === location.href) return
  window.history.pushState(null, '', href)
  window.dispatchEvent(new PopStateEvent('popstate'))
  window.scrollTo(0, 0)
  document.querySelectorAll('.ex-main-pane, .ex-side-pane').forEach(pane => pane.scrollTo(0, 0))
}
