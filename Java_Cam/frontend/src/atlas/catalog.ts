import taxonomy from '../../../reference/KESearch/SurveyLibrary/taxonomy.json' with { type: 'json' }
import paperIndex from '../../../reference/KESearch/SurveyLibrary/index.json' with { type: 'json' }

export type Topic = {
  id: string
  name: string
  name_zh: string
  number: string
  children?: Topic[]
  recommended?: string[]
}

export type Paper = {
  id: string
  title: string
  year: number
  url: string
  pdf: string
  topics: string[]
}

export const topics: Topic[] = taxonomy
export const papers: Paper[] = paperIndex
export const topicById = new Map<string, Topic>()
export const parentById = new Map<string, string>()
export const paperById = new Map(papers.map(paper => [paper.id, paper]))

const papersByTopic = new Map<string, Paper[]>()

function indexTopic(topic: Topic, parent?: Topic) {
  topicById.set(topic.id, topic)
  if (parent) parentById.set(topic.id, parent.id)
  papersByTopic.set(topic.id, [])
  for (const child of topic.children ?? []) indexTopic(child, topic)
}
for (const topic of topics) indexTopic(topic)

for (const paper of papers) {
  // A paper may be tagged with several siblings and their parent.
  // Add the parent once, while retaining the order of the published index.
  const membership = new Set<string>()
  for (const assignedId of paper.topics) {
    let id: string | undefined = assignedId
    while (id && !membership.has(id)) {
      membership.add(id)
      id = parentById.get(id)
    }
  }
  for (const id of membership) papersByTopic.get(id)?.push(paper)
}

export function papersForTopic(id: string | null): Paper[] {
  return id === null ? papers : papersByTopic.get(id) ?? []
}

