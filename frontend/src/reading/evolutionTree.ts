import {indexSurveyBranches, type Evolution, type EvolutionWork, type UndatedEvolutionWork} from './researchEvolutionData'
import {surveyPaperDetails, type SurveyEvidence, type SurveyMap, type SurveyNode, type SurveyPaper} from './surveyMap'

type Work = EvolutionWork|UndatedEvolutionWork
export type EvolutionStart = {year:number|null; basis:'proposal'|'reference'|'unknown'; source?:SurveyEvidence}
export type EvolutionMilestone = {
  id:string
  title:string
  year:number|null
  owner:SurveyNode
  work?:Work
  paper:SurveyPaper
  source?:SurveyEvidence
  contribution:string
  contributionSource?:SurveyEvidence
  primarySource?:{url:string; title:string; text:string; page?:number}
  landmark:boolean
  landmarkSource?:SurveyEvidence
}
export type EvolutionTreeLane = {
  id:string
  kind:'branch'|'direct'
  label:string
  node:SurveyNode
  tone?:number
  start:EvolutionStart
  milestones:EvolutionMilestone[]
  undated:EvolutionMilestone[]
}

function cleanedLabel(text:string) {
  return text.replace(/\s*[(（]§[\d.]+[)）]\s*$/, '').trim()
}

function escaped(text:string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
}

function publicationYear(value:unknown):number|null {
  return typeof value==='number' && Number.isInteger(value) && value>=1000 && value<=2999 ? value : null
}

function excerpt(work?:Work):SurveyEvidence|undefined {
  if (!work?.quote || !work.page) return undefined
  return {text:work.quote,kind:work.quoteKind ?? 'text',sectionId:work.sectionId,page:work.page,blockIndex:work.blockIndex}
}

// A bare year, or "we propose" beside a bibliographic year, cannot date a field's inception.
function firstProposal(label:string,sources:SurveyEvidence[]):EvolutionStart|undefined {
  const name = escaped(cleanedLabel(label))
  if (!name) return
  const year = '([12]\\d{3})'
  const method = '(?:proposed|introduced|formulated|coined)'
  const author = "[A-Z][A-Za-z’'-]+(?: et al\\.?| (?:and|&) [A-Z][A-Za-z’'-]+)?"
  const subject = '(?:^|[.!?]\\s+)(?:the (?:concept|term|idea|method) (?:of )?)?["“]?' + name + '["”]? (?:was|were) (?:first|originally) '+method
  const expressions = [
    new RegExp(subject+' (?:by '+author+' )?in '+year+'\\b','gi'),
    new RegExp(subject+' by '+author+'\\s*\\('+year+'[a-z]?\\)','gi'),
    new RegExp('(?:^|[.!?]\\s+)in '+year+',? '+author+' first '+method+' (?:the (?:concept|term|method) (?:of )?)?["“]?'+name+'["”]?(?=[,.!?]|$)','gi'),
    new RegExp('(?:^|[。！？])\\s*[「“]?'+name+'[」”]?(?:这一(?:概念|术语|方法))?(?:最早于|首次于|最初于)'+year+'年(?:由[^。；，！？]{2,25})?(?:提出|引入|命名)','g'),
    new RegExp('(?:^|[。！？])\\s*[「“]?'+name+'[」”]?(?:概念)?(?:于|在)'+year+'年(?:首次|最早)(?:被|由[^。；，！？]{2,25})?(?:提出|引入|命名)','g'),
  ]
  const matches = new Map<number,SurveyEvidence>()
  for (const source of sources) {
    if (!source.page || !source.text) continue
    for (const sentence of sentences(source.text)) {
      // Conflicting dates or a disputed attribution need more evidence.
      if (new Set(sentence.match(/\b[12]\d{3}\b/g)).size>1 ||
        /\b[12]\d{3}\s*(?:[–/~-]|or)\s*\d{2}\b/i.test(sentence) ||
        /\b(?:not|never|disputed|incorrect|mistaken|falsely|whether|unconfirmed)\b|并非|并不|有争议|存疑|误认为/i.test(sentence)) continue
      for (const pattern of expressions) {
        for (const found of sentence.matchAll(pattern)) matches.set(Number(found[1]),{...source,text:sentence})
      }
    }
  }
  if (matches.size===1) {
    const [year, source] = [...matches][0]
    return {year,basis:'proposal',source}
  }
}

function citedNames(paper:SurveyPaper|undefined,work:Work|undefined) {
  const title = paper?.title || work?.title || ''
  const prefix = title.match(/^([A-Za-z][\w+.-]{2,28}):/)?.[1]
  const names = [paper?.methodLabel,prefix,title.length>=14 ? title : undefined]
  const number = paper?.number ?? work?.number
  if (number && /^\d+$/.test(String(number))) names.push('['+number+']')
  return names.filter((s):s is string=>!!s && s.length>=3).map(escaped)
}

function sentences(text:string) {
  // Split after sentence punctuation. Retain author-year citations such as "et al. [7]".
  return text.trim().split(/(?<=[.!?])\s+(?=[A-Z“])|(?<=[。！？])\s*/).filter(Boolean)
}

function describesWork(text:string,title:string) {
  return text.length>=22 && text.trim().toLowerCase()!==title.trim().toLowerCase() &&
    /\b(?:introduc|develop|propos|measur|detect|improv|compar|evaluat|assess|verif|show|demonstra|present|report|generat|estimat|achiev|identif|design|outperform|leverag|predict|quantif|reduc|provid|appl|calculat|employ|explor|train|learn|use|focus|found|find|test|pioneer|establish|assign|represent|stor|retriev)\w*|\badd(?:s|ed|ing)?\b|提出|引入|构建|设计|评估|检测|衡量|证实|发现|提升|采用|实现|利用|比较|生成|校验|校准/i.test(text)
}

function milestone(id:string, owner:SurveyNode, paper:SurveyPaper, work?:Work):EvolutionMilestone {
  const title = surveyPaperDetails(paper,work).title
  const cited = excerpt(work)
  const sources = [paper?.evidence,cited].filter((s):s is SurveyEvidence=>!!s?.page && s.kind==='text' && !!s.text)
  const names = citedNames(paper,work)
  const identity = names.length ? new RegExp(names.join('|'),'i') : undefined
  const significant = (title+' '+(paper?.methodLabel ?? '')).toLowerCase().match(/[a-z]{4,}/g) ?? []
  const distinctive = [...new Set(significant)].filter(word=>
    !/^(?:using|with|from|based|model[s]?|method[s]?|system[s]?|learning|language|large|analysis|survey|study|approach|paper)$/.test(word))
  let contribution = '', contributionSource:SurveyEvidence|undefined, landmarkSource:SurveyEvidence|undefined
  if (identity) {
    const marker = '(?:'+names.join('|')+')'
    const recognition = new RegExp('(?:seminal|landmark|pioneering) (?:work|study|paper|contribution)(?: (?:by|of))? (?:[A-Z][\\w-]+(?: et al\\.?)? )?'+marker+
      '|'+marker+'(?:,? (?:is|was|represents))? (?:a (?:seminal|landmark|pioneering) (?:study|work|paper)|pioneered\\b)'+
      '|'+marker+'(?:被誉为|被称为|是)(?:该领域的)?(?:里程碑|开创性工作)|开创性工作'+marker,'i')
    for (const source of sources) {
      for (const sentence of sentences(source.text)) {
        if (!landmarkSource && recognition.test(sentence) && !/\b(?:not|never|hardly)\b|并非|并不/i.test(sentence))
          landmarkSource={...source,text:sentence}
        // A long list of neighboring works is evidence of citation, not an individual contribution.
        const numeric = sentence.match(/\[[\d,;\s–-]+\]/g) ?? []
        if (numeric.length>1 || numeric.some(ref=>!/^\[\d+\]$/.test(ref))) continue
        const overlap = !numeric.length && source===paper?.evidence && distinctive.filter(word=>
          new RegExp('\\b'+word+'\\b','i').test(sentence)).length>=2
        if (!contribution && (identity.test(sentence) || overlap) && describesWork(sentence,title)) {
          contribution=sentence
          contributionSource={...source,text:sentence}
        }
      }
    }
  }
  const finding = paper?.findings?.find(f=>f.url && f.text && describesWork(f.text,title))
  let primarySource:EvolutionMilestone['primarySource']
  if (finding) {
    const label = finding.label?.trim()
    contribution = label && label.length>=16 && finding.text.toLowerCase().includes(label.toLowerCase()) ? label : finding.text
    primarySource = {url:finding.url,title:finding.title,text:finding.text,page:finding.page}
    contributionSource=undefined
  }
  return {id,title,year:publicationYear(work?.year) ?? publicationYear(paper?.year),owner,work,paper,
    source:contributionSource ?? paper?.evidence ?? cited, contribution,contributionSource,primarySource,
    landmark:!!landmarkSource,landmarkSource}
}

export function compareMilestonesInYear(a:EvolutionMilestone,b:EvolutionMilestone) {
  return Number(b.landmark)-Number(a.landmark) || Number(!!b.contribution)-Number(!!a.contribution) ||
    Number(b.paper?.origin==='figure')-Number(a.paper?.origin==='figure') ||
    Number(!!b.primarySource)-Number(!!a.primarySource) || a.id.localeCompare(b.id)
}

function startOf(label:string, evidence:SurveyEvidence[], items:EvolutionMilestone[]):EvolutionStart {
  const proposal = firstProposal(label,evidence)
  if (proposal) return proposal
  const first = items.find(m=>m.year!==null)
  return first ? {year:first.year,basis:'reference',source:first.source} : {year:null,basis:'unknown'}
}

export type ChronologyItem = {point:EvolutionMilestone; lane:EvolutionTreeLane}
export type ChronologyYear = {year:number|null; items:ChronologyItem[]}
type EvolutionTree = {rootLabel:string; rootStart:EvolutionStart; lanes:EvolutionTreeLane[]; years:number[]; chronology:ChronologyYear[]}

// Prefer the assignment with the strongest evidence for a jointly cited paper. Within
// a year, offer one work from each represented lane before offering a second from any.
function groupChronology(lanes:EvolutionTreeLane[]):ChronologyYear[] {
  const unique=new Map<string,ChronologyItem>()
  for (const lane of lanes) {
    for (const point of [...lane.milestones,...lane.undated]) {
      const previous=unique.get(point.id)
      if (!previous || compareMilestonesInYear(point,previous.point)<0) unique.set(point.id,{point,lane})
    }
  }
  const years=new Map<number|null,Map<string,ChronologyItem[]>>()
  for (const item of unique.values()) {
    const grouped=years.get(item.point.year) ?? new Map<string,ChronologyItem[]>()
    const bucket=grouped.get(item.lane.id) ?? []
    bucket.push(item)
    grouped.set(item.lane.id,bucket)
    years.set(item.point.year,grouped)
  }
  const compare=(a:ChronologyItem,b:ChronologyItem)=>compareMilestonesInYear(a.point,b.point)
  return [...years].sort(([a],[b])=>(a ?? Infinity)-(b ?? Infinity)).map(([year,groups])=>{
    const items:ChronologyItem[]=[]
    let buckets=[...groups.values()].map(group=>group.sort(compare))
    for (let round=0;buckets.length;round++) {
      items.push(...buckets.map(group=>group[round]).sort(compare))
      buckets=buckets.filter(group=>group.length>round+1)
    }
    return {year,items}
  })
}

export function buildEvolutionTree(map:SurveyMap|undefined, evolution:Evolution, scope=''):EvolutionTree {
  const index = indexSurveyBranches(map?.status==='ready' ? map : undefined)
  const focus = index.byId.get(scope)
  const rootLabel = focus?.label || map?.rootLabel || map?.title || '研究演进'
  const lanes:EvolutionTreeLane[] = []
  if (!map || !index.roots.length || (scope && !focus)) return {
    rootLabel,rootStart:{basis:'unknown',year:null},lanes,years:[],chronology:[],
  }
  const allWorks = new Map<string,Work>()
  for (const work of evolution.undatedWorks ?? []) allWorks.set(work.id,work)
  for (const work of evolution.works) allWorks.set(work.id,work)
  const resources = new Set(evolution.resourceIds)
  const candidates = new Map<string,Map<string,EvolutionMilestone>>()

  function lane(id:string, label:string, kind:EvolutionTreeLane['kind'], node:SurveyNode) {
    if (candidates.has(id)) return candidates.get(id)!
    const items = new Map<string,EvolutionMilestone>()
    candidates.set(id,items)
    const root = index.paths.get(node.id)?.[0]
    lanes.push({id,label,kind,node,tone:root ? index.roots.indexOf(root) : undefined,
      start:{basis:'unknown',year:null},milestones:[],undated:[]})
    return items
  }
  const mapYears = new Map<string,Set<number>>()
  for (const node of index.byId.values()) for (const p of node.papers) {
    const year=publicationYear(p.year)
    if (!year) continue
    const years=mapYears.get(p.referenceId) ?? new Set<number>()
    years.add(year)
    mapYears.set(p.referenceId,years)
  }
  const children = focus ? [...index.byId.values()].filter(n=>n.parentId===scope) : index.roots
  for (const n of children) lane(n.id,n.label,'branch',n)
  for (const node of index.byId.values()) {
    const path=index.paths.get(node.id) || []
    const depth = focus ? path.findIndex(n=>n.id===focus.id) : -1
    if (focus && depth===-1) continue
    const child = path[depth+1]
    for (const paper of node.papers) {
      if (resources.has(paper.referenceId)) continue
      const items = child ? lane(child.id,child.label,'branch',child) : lane(scope,children.length?'本分支直接引用':node.label,'direct',node)
      const work=allWorks.get(paper.referenceId)
      const years=mapYears.get(paper.referenceId)
      const year=publicationYear(work?.year) ?? (years?.size===1 ? [...years][0] : null)
      const candidate=milestone(paper.referenceId,node,paper,work)
      candidate.year=year
      const previous=items.get(candidate.id)
      if (!previous || compareMilestonesInYear(candidate,previous)<0) items.set(candidate.id,candidate)
    }
  }
  const years = new Set<number>()
  const dated:EvolutionMilestone[] = []
  for (const row of lanes) {
    const all = [...candidates.get(row.id)!.values()]
    row.milestones=all.filter(m=>m.year!==null).sort((a,b)=>a.year!-b.year! || compareMilestonesInYear(a,b))
    row.undated=all.filter(m=>m.year===null).sort(compareMilestonesInYear)
    row.start=startOf(row.node.label,row.kind==='branch' ? [...row.node.evidence,...row.node.originEvidence ?? []] : [],row.milestones)
    if (row.start.year!==null) years.add(row.start.year)
    for (const item of row.milestones) years.add(item.year!)
    dated.push(...row.milestones)
  }
  dated.sort((a,b)=>a.year!-b.year!)
  const rootStart=startOf(rootLabel,focus ? [...focus.evidence,...focus.originEvidence ?? []] : [...map?.figures ?? [],...map?.originEvidence ?? []],dated)
  if (rootStart.year!==null) years.add(rootStart.year)
  return {rootLabel, rootStart, lanes, years:[...years].sort((a,b)=>a-b),chronology:groupChronology(lanes)}
}
