import {referenceTitle, type ReferenceSource} from './reference'

export type SurveyEvidence = {
  sectionId:string
  page:number
  blockIndex:number|null
  text:string
  kind:'text'|'figure'|'table'
}

export type SurveyPaper = {
  referenceId:string
  number?:number|string|null
  title?:string
  year?:number|null
  evidence:SurveyEvidence
  origin?:'figure'|'survey'|'supplement'
  citationLabel?:string
  methodLabel?:string
  findings?:{label:string; relation:string; text:string; url:string; title:string; section:'abstract'|'fulltext'; page?:number}[]
}

export type SurveyNode = {
  id:string
  parentId:string|null
  label:string
  relation:string
  origin:'author'|'inferred'
  verifiedByAgent?:boolean
  evidence:SurveyEvidence[]
  originEvidence?:SurveyEvidence[]
  papers:SurveyPaper[]
}

export type SurveyMap = {
  title:string
  mapVersion?:string
  rootLabel?:string
  structure?:'author-figure'|'synthesized'
  nodes:SurveyNode[]
  figures:SurveyEvidence[]
  originEvidence?:SurveyEvidence[]
  mode:'extractive'|'agent'
  canRefine:boolean
  status:'ready'|'building'|'failed'
  stage?:'survey'|'literature'
  expansion?:{status:'ready'|'partial'|'unavailable'|'empty'; attemptedPapers:number; readPapers:number; usedPapers:number; addedPapers:number; addedAssignments:number; retryable:boolean}
  message?:string
}

export function originLabel(node:SurveyNode) {
  if (node.origin === 'author') return node.verifiedByAgent ? '作者明确 · Agent 核对' : '作者明确'
  return node.verifiedByAgent ? 'Agent 核对' : '原文归纳'
}

export function surveyPaperDetails(paper:SurveyPaper, reference?:ReferenceSource) {
  return {
    title:paper.title || (reference && referenceTitle(reference)) || paper.findings?.[0]?.title || paper.citationLabel || paper.referenceId,
    number:reference?.number ?? paper.number,
  }
}

export function paperOrigin(paper:SurveyPaper) {
  if (paper.origin==='figure' || (!paper.origin && paper.evidence.kind==='figure')) return '原图示例'
  return paper.origin==='supplement' ? '正文补充' : '综述引用'
}

