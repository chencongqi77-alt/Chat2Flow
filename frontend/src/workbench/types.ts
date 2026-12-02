import { urlFor, type Topic } from '../explore/data'

export type WorkbenchPaperPreview = {
  summary?: string
  authors?: string
  venue?: string
  year?: number
}

export type WorkbenchPaper = WorkbenchPaperPreview & {
  id: string
  title: string
  year: number
  url: string
  topics: string[]
}

export type WorkbenchOrganization = 'source' | 'queued' | 'running' | 'awaiting_selection' | 'semantic' | 'failed'

export type WorkbenchDirectoryPlan = {
  id: string
  label: string
  description: string
  groups: {label: string; scope: string; children: {label: string; scope: string}[]}[]
}

export type PersonalWorkbenchCard = {
  id: string
  title: string
  description?: string
  sourceUrl: string | null
  createdAt: string
  topicCount: number
  paperCount: number
  attachmentCount?: number
  organization?: WorkbenchOrganization
}

export type WorkbenchAttachment = {
  id: string
  name: string
  type: string
  size: number
}

export type PersonalWorkbenchDetail = PersonalWorkbenchCard & {
  instructions?: string
  attachments?: WorkbenchAttachment[]
  organizationError?: string | null
  directoryReady?: boolean
  plans?: WorkbenchDirectoryPlan[] | null
  selectedPlanId?: string | null
  guide?: {intro: string; sections: {title: string; text: string}[]} | null
  topics: Topic[]
  papers: WorkbenchPaper[]
}

export const PERSONAL_WORKBENCHES_API = '/api/personal-workbenches'

export function workbenchUrl(id: string, topicId?: string, focus?: string) {
  return urlFor('/', {workbench: id, topicId, focus})
}
