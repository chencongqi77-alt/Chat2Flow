import {BookOpen, ExternalLink, LocateFixed} from 'lucide-react'
import ReferenceLinks from './ReferenceLinks'
import type {ReferenceSource} from './reference'
import {originLabel, paperOrigin, surveyPaperDetails, type SurveyEvidence, type SurveyMap, type SurveyNode} from './surveyMap'
import type {Section} from './types'
import './citation-roadmap.css'

type Props = {
  map:SurveyMap
  node?:SurveyNode
  paperId?:string
  sections:Section[]
  references?:Record<string,ReferenceSource>
  onLocate:(source:SurveyEvidence)=>void
  onSelect:(node:SurveyNode,paperId:string)=>void
}

const sourceLabels = {text:'正文',figure:'图',table:'表'}

function Evidence({source, sections, onLocate}:{source:SurveyEvidence} & Pick<Props,'sections'|'onLocate'>) {
  const section = sections.find(item => item.id === source.sectionId)
  return <figure className="survey-evidence">
    <blockquote>{source.text}</blockquote>
    <figcaption>
      <button type="button" aria-label={`定位第 ${source.page} 页原文`} onClick={() => onLocate(source)}>
        <LocateFixed size={13} aria-hidden="true"/>{sourceLabels[source.kind]} · 第 {source.page} 页
      </button>
      {section && <span>{section.level === 0 ? '篇首' : section.title}</span>}
    </figcaption>
  </figure>
}

export default function SurveyMapInspector({map,node,paperId,sections,references,onLocate,onSelect}:Props) {
  if (!node) {
    const papers = new Set(map.nodes.flatMap(item => item.papers.map(paper => paper.referenceId)))
    const hasSeparateTitle = !map.rootLabel || map.rootLabel.toLowerCase() !== map.title.toLowerCase()
    return <section className="survey-inspector" aria-label="导图概览">
      <h3>{map.rootLabel || '导图概览'}</h3>
      {hasSeparateTitle && <p className="survey-document-title">{map.title}</p>}
      <p className="survey-overview-counts">{map.nodes.length} 个分类与概念 · {papers.size} 篇关联文献</p>
      {map.expansion && map.expansion.addedAssignments>0 && <p className="survey-inspector-hint">
        从综述正文补充了 {map.expansion.addedAssignments} 处文献归属。</p>}
      {map.figures.length > 0 && <div className="survey-inspector-section"><h4>原文分类图表</h4>
        {map.figures.map((figure,index) => <Evidence key={index} source={figure} sections={sections} onLocate={onLocate}/>)}
      </div>}
    </section>
  }

  const selected = node.papers.find(paper=>paper.referenceId===paperId)
  const parent = map.nodes.find(item=>item.id===node.parentId)
  const papers = selected ? [selected] : node.papers
  return <section className="survey-inspector" aria-label="概念依据">
    <header>
      <span className={'survey-origin survey-origin-' + node.origin}>{originLabel(node)}</span>
      <h3>{node.label}</h3>
      {node.relation && <p className="survey-relation">{parent && <>{parent.label} · </>}{node.relation}</p>}
    </header>
    {!selected && <div className="survey-inspector-section"><h4>原文依据</h4>
      {node.evidence.map((source,index) => <Evidence key={index} source={source} sections={sections} onLocate={onLocate}/>)}
    </div>}
    {papers.length>0 && <div className="survey-inspector-section">
      <h4>{selected ? '选中文献' : '关联文献'}<span>{papers.length} 篇</span></h4>
      <ol className="survey-references" aria-label={selected ? '选中文献' : '关联文献'}>
        {papers.map(paper=>{
          const reference = references?.[paper.referenceId]
          const {number,title} = surveyPaperDetails(paper,reference)
          return <li key={paper.referenceId}>
            <span className="survey-cite-provenance">{paperOrigin(paper)}{paper.methodLabel && paper.methodLabel!==title && ' · '+paper.methodLabel}</span>
            <h5>{selected ? <><BookOpen size={14} aria-hidden="true"/>{number != null && `[${number}] `}{title}</> :
              <button type="button" onClick={()=>onSelect(node,paper.referenceId)}>{number != null && `[${number}] `}{title}</button>}
            </h5>
            {selected && <>
              {reference && <div className="reading-citation-meta"><ReferenceLinks reference={reference}/></div>}
              <h4 className="survey-quote-heading">综述引用位置</h4>
              <Evidence source={paper.evidence} sections={sections} onLocate={onLocate}/>
            </>}
          </li>
        })}
      </ol>
    </div>}
    {!!selected?.findings?.length && <div className="survey-inspector-section"><h4>被引论文依据</h4>
      {selected.findings.map((source,i)=><figure className="survey-evidence survey-primary" key={i}>
        {source.label && <h5>{source.label}</h5>}
        <blockquote>{source.text}</blockquote>
        <figcaption><a href={source.url} target="_blank" rel="noreferrer">
          {source.section==='abstract' ? '阅读论文摘要' : source.page ? '阅读论文第 '+source.page+' 页' : '阅读论文正文'}
          <ExternalLink size={12} aria-hidden="true"/></a></figcaption>
      </figure>)}
    </div>}
  </section>
}
