import {briefLabel, type ChatDraft} from './chatApi'

export type PdfSelection = {text:string; first:number; last:number}

// Brief has a dedicated server mode. The other presets travel as ordinary
// instructions so that history and follow-up turns retain the actual request.
export const skills = [
  {id:'brief', label:briefLabel, hint:'概括核心问题、方法与结论', prompt:''},
  {id:'explain', label:'解释概念', hint:'从直观含义讲到文中的用法',
    prompt:'结合原文，用通俗的话解释概念的含义和辨别它的关键。严格遵守提问中指定的格式、范围和长度，只在有助于理解时举例。'},
  {id:'compare', label:'对比方法', hint:'按原理、条件和局限对照',
    prompt:'比较材料中的主要方法，用精简的 Markdown 表格对照核心原理、适用条件和局限，再说明如何取舍。没有直接对照实验时不要断言优劣。'},
  {id:'contribution', label:'提炼贡献', hint:'区分综述贡献与已有工作',
    prompt:'用 Markdown 要点提炼这篇综述的主要贡献，每点说明原有问题、作者做了什么以及依据。分别标明综述自身贡献和被引用工作的成果。'},
  {id:'limits', label:'分析局限', hint:'梳理证据缺口和后续问题',
    prompt:'用 Markdown 分点梳理原文明确提出的局限及其影响，再给出可验证的后续研究问题。区分作者的结论与推测，标明缺少哪些证据。'},
] as const
export type Skill = typeof skills[number]
const topics:Record<Skill['id'],string> = {
  brief:'要点概览', explain:'概念解释', compare:'方法对比', contribution:'论文贡献', limits:'研究局限',
}
const explainSelection='请结合上下文解释这段选文。'

export function pageLabel({first,last}:PdfSelection) {
  return '第 '+first+(last===first ? '' : '–'+last)+' 页'
}

function shortTitle(value:string, limit:number) {
  const chars=Array.from(value.replace(/[\s\u0000-\u001f\u007f-\u009f]+/gu,' ').trim())
  return chars.length<=limit ? chars.join('') : chars.slice(0,limit-1).join('').trimEnd()+'…'
}

export function readingTitle(draft:Pick<ChatDraft,'text'|'sectionIds'> & {images:readonly unknown[]}, skill:Skill|undefined|null, quote:PdfSelection|null, sectionTitle?:string) {
  const question=shortTitle(quote && draft.text===explainSelection ? '' : draft.text,32)
  if (question) return question
  const scope=quote ? pageLabel(quote) : sectionTitle ? shortTitle(sectionTitle,18)+(draft.sectionIds.length>1?'等章节':'') : ''
  const topic=skill ? topics[skill.id] : quote ? '选文解读' : draft.images.length ? '图片解读' : '章节讨论'
  return scope ? scope+' · '+topic : skill?.id==='brief' ? '全文概览' : topic
}

export function composeDraft(draft:ChatDraft, skill:Skill|null, quote:PdfSelection|null, sectionTitle?:string):ChatDraft {
  const parts=[draft.text.trim()]
  if (skill?.prompt) parts.push(skill.prompt)
  if (quote) {
    if (!skill && !parts[0]) parts.push(explainSelection)
    parts.push('【PDF 选文 · '+pageLabel(quote)+'】\n'+quote.text)
  }
  return {...draft,initialTitle:readingTitle(draft,skill,quote,sectionTitle),skill:skill?.id==='brief'?'brief':null,text:parts.filter(Boolean).join('\n\n')}
}

export function readQuestion({text,skill}:Pick<ChatDraft,'text'|'skill'>) {
  const match=/【PDF 选文 · 第 (\d+)(?:–(\d+))? 页】\n([^\n]+)$/.exec(text)
  const quote=match ? {first:Number(match[1]),last:Number(match[2]||match[1]),text:match[3]} : null
  const query=match ? text.slice(0,match.index).trimEnd() : text
  const preset=skill==='brief' ? skills[0] : skills.find(s=>s.prompt && (query===s.prompt||query.endsWith('\n\n'+s.prompt)))
  return {preset,label:preset?.label,quote,text:preset?.prompt ? query.slice(0,-preset.prompt.length).trimEnd() : query}
}
