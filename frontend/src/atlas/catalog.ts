import {getJson} from '../api'
import {resolveTopicId, type TopicAliases} from '../explore/data'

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

export const topics: Topic[] = []
export const papers: Paper[] = []
export const topicById = new Map<string, Topic>()
export const parentById = new Map<string, string>()
export const paperById = new Map<string, Paper>()
let topicAliases: TopicAliases

const papersByTopic = new Map<string, Paper[]>()
const formerAgentBranches = new Set(['agent-evaluation', 'safety-robustness', 'security-privacy'])

function indexTopic(topic: Topic, parent?: Topic) {
  topicById.set(topic.id, topic)
  if (parent) parentById.set(topic.id, parent.id)
  papersByTopic.set(topic.id, [])
  for (const child of topic.children ?? []) indexTopic(child, topic)
}
export async function loadAtlasCatalog() {
  const [taxonomy, index, aliases] = await Promise.all([
    getJson<Topic[]>('/api/catalog/legacy/taxonomy'),
    getJson<Paper[]>('/api/catalog/legacy/index'),
    getJson<TopicAliases>('/api/catalog/topic-aliases'),
  ])
  topicAliases = aliases
  topics.push(...taxonomy)
  papers.push(...index)
  for (const topic of topics) indexTopic(topic)

  for (const paper of papers) {
    paperById.set(paper.id, paper)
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
}

export function resolveAtlasTopic(id: string | null, paper?: Paper) {
  const canonical = resolveTopicId(id, topicAliases)
  if (id === 'agent-evaluation-trustworthiness' && canonical !== id) {
    return paper?.topics.find(topic => formerAgentBranches.has(topic)) ?? canonical
  }
  return canonical
}

export function papersForTopic(id: string | null): Paper[] {
  return id === null ? papers : papersByTopic.get(id) ?? []
}
