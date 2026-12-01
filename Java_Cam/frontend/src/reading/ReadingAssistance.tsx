import {useRef, type KeyboardEvent, type ReactNode, type Ref} from 'react'
import {BookOpen, Languages, MessageCircle, PanelRightClose, PanelRightOpen} from 'lucide-react'
import QuestionBox from './QuestionBox'
import TranslationBox from './TranslationBox'

const tools = [
  {id:'citations', label:'引用', Icon:BookOpen},
  {id:'translation', label:'翻译', Icon:Languages},
  {id:'questions', label:'问答', Icon:MessageCircle},
] as const
export type AssistanceTab = typeof tools[number]['id']

export default function ReadingAssistance({jobId, active, onSelect, open, onToggle, onLocate, citationPanel, showingMap, children}: {
  jobId:string; active:AssistanceTab; onSelect:(value:AssistanceTab)=>void
  open:boolean; onToggle:()=>void; onLocate:(page:number)=>void; citationPanel:Ref<HTMLDivElement>; showingMap?:boolean; children:ReactNode
}) {
  const tabList = useRef<HTMLDivElement>(null)
  function moveTab(event:KeyboardEvent, index:number) {
    let next:number
    switch (event.key) {
      case 'ArrowLeft': next=(index+tools.length-1)%tools.length; break
      case 'ArrowRight': next=(index+1)%tools.length; break
      case 'Home': next=0; break
      case 'End': next=tools.length-1; break
      default: return
    }
    event.preventDefault()
    onSelect(tools[next].id)
    tabList.current?.querySelectorAll('button')[next].focus()
  }
  const ToggleIcon=open ? PanelRightClose : PanelRightOpen
  return <aside className="knowledge-inspector" id="knowledge-inspector" aria-label="阅读辅助">
    <div className="knowledge-heading">
      <h2>阅读辅助</h2>
      <button type="button" aria-label={open?'收起阅读辅助':'展开阅读辅助'} title={open?'收起阅读辅助':'展开阅读辅助'}
        aria-expanded={open} aria-controls="assistance-tabs knowledge-evidence" onClick={onToggle}><ToggleIcon size={17}/></button>
    </div>
    <div className="assistance-tabs" id="assistance-tabs" role="tablist" aria-label="阅读辅助" ref={tabList}>
      {tools.map(({id, label, Icon},index) =>
        <button key={id} id={'tab-'+id} type="button" role="tab" aria-selected={active===id} tabIndex={active===id ? 0 : -1}
          aria-controls={'panel-'+id} onKeyDown={event=>moveTab(event,index)} onClick={()=>onSelect(id)}>
          <Icon size={17} strokeWidth={1.8} aria-hidden="true"/>{id==='citations' && showingMap ? '依据' : label}
        </button>)}
    </div>
    <div id="knowledge-evidence">
      <div id="panel-citations" ref={citationPanel} role="tabpanel" aria-labelledby="tab-citations" hidden={active!=='citations'}>{children}</div>
      <div id="panel-translation" role="tabpanel" aria-labelledby="tab-translation" hidden={active!=='translation'}>
        <TranslationBox jobId={jobId}/>
      </div>
      <div id="panel-questions" role="tabpanel" aria-labelledby="tab-questions" hidden={active!=='questions'}>
        <QuestionBox jobId={jobId} onLocate={onLocate}/>
      </div>
    </div>
  </aside>
}
