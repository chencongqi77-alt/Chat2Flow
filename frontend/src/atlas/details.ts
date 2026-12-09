import { papersForTopic, topicById, topics } from './catalog'
import { showDetails } from './upstream/detail.js'
export { closeDetails } from './upstream/detail.js'

const rootTopic = { id: 'root', name: 'Large Language Model Surveys', name_zh: '大语言模型综述', children: topics }

export function showTopicDetails(id: string | null, onClose?: () => void, paperId?: string) {
  const topic = id === null ? rootTopic : topicById.get(id)
  if (!topic) return
  const allPapers = papersForTopic(id)
  const directPapers = id === null ? [] : allPapers.filter(paper => paper.topics.includes(id))
  const release = showDetails({ ...topic, allPapers, directPapers }, onClose)
  if (!paperId) return release
  const scroll = document.querySelector<HTMLElement>('#details .detail-scroll')
  const row = scroll?.querySelector<HTMLElement>(`[data-paper-id="${CSS.escape(paperId)}"]`)
  if (scroll && row) {
    row.classList.add('located')
    scroll.scrollTop += row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 8
    row.querySelector<HTMLAnchorElement>('.detail-paper-title')?.focus({ preventScroll: true })
  }
  return release
}
