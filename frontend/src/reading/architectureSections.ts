import type {SurveyMap,SurveyNode} from './surveyMap'
import type {Section} from './types'

// Supplement the displayed reading map from numbered PDF headings. The saved taxonomy stays intact.
export function withPrintedSections(map:SurveyMap|undefined,sections?:Section[]):SurveyMap|undefined{
  if(!map||!sections?.length)return map
  const norm=(s:string)=>s.split(/\.\s+[A-Z][a-z]+\s/)[0].trim().toLowerCase()
  const names=new Map(map.nodes.map(n=>[norm(n.label),n]))
  const numbered=new Map<string,SurveyNode>(),added:SurveyNode[]=[],parents=new Map<string,string>(),order=new Map<string,number>()
  let last:SurveyNode|undefined
  for(const [i,s] of sections.entries()){
    const m=/^(\d+(?:\.\d+)*)\.?\s+(.+)$/.exec(s.title.trim())
    if(!m||!s.page){
      const sub=/^\d+\)\s+(.+)/.exec(s.title)
      const item=sub&&names.get(norm(sub[1]))
      if(last&&item&&map.mode==='extractive'&&item.origin==='author'&&!item.parentId&&item.evidence.some(e=>e.sectionId===s.id)){
        parents.set(item.id,last.id);order.set(item.id,i)
      }
      continue
    }
    const parent=m[1].includes('.')?numbered.get(m[1].slice(0,m[1].lastIndexOf('.'))):undefined
    let node=names.get(norm(m[2]))
    if(node){
      if(parent&&map.mode==='extractive'&&node.origin==='author'&&node.evidence.some(e=>e.sectionId===s.id))parents.set(node.id,parent.id)
    }else if(parent){
      node={id:'ar-section:'+s.id,label:m[2],parentId:parent.id,relation:'原文小节',origin:'author',
        evidence:[{sectionId:s.id,page:s.page,blockIndex:null,kind:'text',text:s.title}],papers:[]}
      added.push(node)
    }
    last=node
    if(node){numbered.set(m[1],node);order.set(node.id,i)}
  }
  if(!added.length&&!parents.size)return map
  const nodes=[...map.nodes.map(n=>parents.has(n.id)?{...n,parentId:parents.get(n.id)!}:n),...added]
  // Keep unmatched nodes in their existing order after the confirmed printed headings.
  nodes.sort((a,b)=>(order.get(a.id)??Infinity)-(order.get(b.id)??Infinity))
  return {...map,nodes}
}
