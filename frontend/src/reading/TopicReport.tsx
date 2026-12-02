import {useMemo, useRef} from 'react'
import {ArrowDown, LocateFixed} from 'lucide-react'
import ReferenceLinks from './ReferenceLinks'
import type {ReferenceSource} from './reference'

type Evidence = {
  id:string; documentId:string; sectionId:string; sectionTitle:string; page:number|null; blockIndex:number|null
  quote:string; sourceLead?:string; sourceContext?:string; claim:string; questionIds:string[]; papers:{id:string; title:string; year?:number}[]
  table?:{row:number; headers:string[]; caption:string; sourceRow:string}
}
export type Report = {
  title:string
  markdown:string
  questions:{id:string; question:string}[]
  sections:{
    title:string; questionIds:string[]; paragraphs:{text:string; evidenceIds:string[]}[]
    table?:{headers:string[]; rows:{cells:string[]; evidenceIds:string[]}[]}
    flow?:{steps:{text:string; evidenceIds:string[]}[]}
  }[]
  evidence:Evidence[]
  gaps:{questionId:string; description:string}[]
}
export type SourceProps = {
  references?:Record<string,ReferenceSource>
  onLocate:(page:number,blockIndex?:number,sectionId?:string)=>void
}

export default function TopicReport({report,onLocate,references,sourceCurrent}:SourceProps & {report:Report; sourceCurrent:boolean}) {
  const sources = useRef<HTMLDivElement>(null)
  const {citedEvidence, gaps} = useMemo(() => {
    const ids = new Set<string>()
    for (const section of report.sections) {
      const content = [...section.paragraphs, ...(section.flow?.steps ?? []), ...(section.table?.rows ?? [])]
      for (const item of content) {
        for (const id of item.evidenceIds) ids.add(id)
      }
    }
    const available = new Set(report.evidence.map(item => item.id))
    const gaps = report.gaps.map(gap => gap.description.split(/(\[E\d+\]|\bE\d+\b)/g).map((part,index) => {
      if (index % 2 === 0) return part
      const id = part.startsWith('[') ? part.slice(1,-1) : part
      if (!available.has(id)) return part
      ids.add(id)
      return {id}
    }))
    return {citedEvidence:report.evidence.filter(item => ids.has(item.id)), gaps}
  }, [report])
  function citation(id:string, key:string|number) {
    return <button className="report-cite" title={'查看原文依据 '+id} aria-label={'查看原文依据 '+id} key={key}
      onClick={() => {
        const item = sources.current?.querySelector<HTMLDetailsElement>('#report-source-'+CSS.escape(id))
        if (item) {
          item.open = true
          item.querySelector('summary')?.focus({preventScroll:true})
          item.scrollIntoView({block:'nearest'})
        }
      }}>[{id}]</button>
  }
  function citations(ids:string[]) {
    return ids.map(id => citation(id,id))
  }

  return <article className="topic-report" aria-label="专题报告正文">
    <h2>{report.title}</h2>
    {!sourceCurrent && <p className="account-hint">生成报告时的综述版本已不可用。以下摘录和页码保留自当时的原文。</p>}
    {report.questions.length > 0 && <details className="report-questions">
      <summary>研究问题（{report.questions.length}）</summary>
      <ol>{report.questions.map(question => <li key={question.id}>{question.question}</li>)}</ol>
    </details>}
    {report.sections.map((section,index) => <section key={index}>
      <h3>{section.title}</h3>
      {section.paragraphs.map((paragraph,i) => <p key={i}>{paragraph.text} {citations(paragraph.evidenceIds)}</p>)}
      {section.flow && section.flow.steps.length > 0 && <ol className="report-flow" aria-label={section.title+'技术流程'}>
        {section.flow.steps.map((step,i) => <li key={i}>
          {i > 0 && <ArrowDown aria-hidden="true" size={15}/>}
          <div><span aria-hidden="true">{i+1}</span><p>{step.text} {citations(step.evidenceIds)}</p></div>
        </li>)}
      </ol>}
      {section.table && <div className="report-table" tabIndex={0} role="region" aria-label={section.title+'比较表'}>
        <table><thead><tr>{section.table.headers.map((header,i) => <th scope="col" key={i}>{header}</th>)}<th scope="col">依据</th></tr></thead>
        <tbody>{section.table.rows.map((row,i) => <tr key={i}>{row.cells.map((cell,j) => <td key={j}>{cell}</td>)}<td>{citations(row.evidenceIds)}</td></tr>)}</tbody></table>
      </div>}
    </section>)}
    {gaps.length > 0 && <section>
      <h3>尚待研究的问题</h3>
      <ul>{gaps.map((parts,i) => <li key={i}>{parts.map((part,j) => typeof part === 'string' ? part : citation(part.id,j))}</li>)}</ul>
    </section>}
    {citedEvidence.length > 0 && <section ref={sources} className="report-sources">
      <h3>原文依据</h3>
      {citedEvidence.map(item => <details key={item.id} id={'report-source-'+item.id}>
        <summary><b>{item.id}</b> {item.sectionTitle}{item.page && <small> · 第 {item.page} 页</small>}</summary>
        {item.claim && <p>{item.claim}</p>}
        {item.table && <p className="report-table-source">{item.table.caption || '原文表格'} · 第 {item.table.row} 行</p>}
        {item.sourceLead && <p className="report-table-source">原段开头 · {item.sourceLead}</p>}
        {item.sourceContext && item.sourceContext !== item.sourceLead &&
          <p className="report-table-source">原文上文 · {item.sourceContext}</p>}
        <blockquote>{item.quote}</blockquote>
        {sourceCurrent && item.page != null && item.page > 0 && <button className="report-link" type="button"
          onClick={() => onLocate(item.page!, item.blockIndex ?? undefined, item.sectionId)}>
          <LocateFixed size={14} aria-hidden="true"/>定位第 {item.page} 页原文
        </button>}
        {item.papers.length > 0 && <ul className="report-papers" aria-label="相关论文">
          {item.papers.map(paper => <li key={paper.id}>{paper.title}{paper.year ? ' · '+paper.year : ''}
            {sourceCurrent && references?.[paper.id] && <div><ReferenceLinks reference={references[paper.id]}/></div>}
          </li>)}
        </ul>}
      </details>)}
    </section>}
  </article>
}
