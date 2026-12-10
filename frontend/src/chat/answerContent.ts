import type {ChatMessage} from './chatApi'
import {pageLabel, readingTitle, readQuestion} from './readingPrompts'
import type {Section} from '../reading/types'
import {markdownBlocks} from '../reading/notes/markdown'
import {heading, paragraph, type AnswerEntry} from '../reading/notes/notebook'

// Keep citations in older answers outside closing table rows and code fences.
// Apply the same rule on screen and in the notebook.
export function answerMarkdown(text:string) {
  return text.replace(/(\||^`{3,}|^~{3,}) +(\[\d+\](?:\[\d+\])*)$/gm,'$1\n\n$2')
}

export function noteFromReply(key:string,reply:ChatMessage,question:ChatMessage,sections:Section[]):AnswerEntry {
  const {preset,text,quote}=readQuestion(question)
  const scope=sections.find(section=>section.id===question.sectionIds[0])?.title
  const title=heading('AI · '+readingTitle({...question,text},preset,quote,scope))
  const blocks:AnswerEntry['blocks']=[{...title,attrs:{...title.attrs,answerId:key}}]

  if(question.sectionIds.length) {
    blocks.push(paragraph(question.sectionIds.map(id=>sections.find(s=>s.id===id)?.title??id).join(' · ')))
  }
  if(text)blocks.push(paragraph('提问：'+text))
  if(quote)blocks.push({type:'blockquote',content:[paragraph('选文 · '+pageLabel(quote)+'　'+quote.text)]})
  try { blocks.push(...markdownBlocks(answerMarkdown(reply.text),'answer')) }
  catch { blocks.push(paragraph(reply.text)) }

  for(const [index,source] of reply.sources.entries()){
    const label={type:'text',text:'['+(index+1)+'] '+(source.sectionTitle||'综述原文')}
    const pageLink=source.page && source.page>0 ? [{
      type:'text',text:' · 第 '+source.page+' 页',
      marks:[{type:'answerSource',attrs:{page:source.page,block:source.blockIndex}}],
    }] : []
    blocks.push({type:'blockquote',content:[{type:'paragraph',content:[label,...pageLink]},paragraph(source.quote)]})
  }
  return {key,blocks}
}
