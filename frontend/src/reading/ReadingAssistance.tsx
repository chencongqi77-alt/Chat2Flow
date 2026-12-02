import {lazy, Suspense, useRef, useState, type KeyboardEvent, type ReactNode, type Ref} from 'react'
import {BookOpen, MessagesSquare, PanelRightClose, PanelRightOpen} from 'lucide-react'
import type {SourceProps} from './TopicReport'
import type {Section} from './types'

const SurveyChat = lazy(() => import('./SurveyChat'))
const tools = [
  {id:'citations', label:'引用', Icon:BookOpen},
  {id:'reports', label:'AI 对话', Icon:MessagesSquare},
] as const
export type AssistanceTab = typeof tools[number]['id']

export default function ReadingAssistance({jobId, active, onSelect, open, onToggle, citationPanel, showingMap, chatProps, children}: {
  jobId:string; active:AssistanceTab; onSelect:(value:AssistanceTab)=>void
  chatProps:SourceProps & {ready:boolean;sections:Section[];suggestedTopic?:string}
  open:boolean; onToggle:()=>void; citationPanel:Ref<HTMLDivElement>; showingMap?:boolean; children:ReactNode
}) {
  const tabList = useRef<HTMLDivElement>(null)
  const [reportVisited,setReportVisited] = useState(active === 'reports')
  function select(id:AssistanceTab) {
    if (id === 'reports') setReportVisited(true)
    onSelect(id)
  }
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
    select(tools[next].id)
    tabList.current?.querySelectorAll('button')[next].focus()
  }
  const ToggleIcon=open ? PanelRightClose : PanelRightOpen
  return <aside className="knowledge-inspector" id="knowledge-inspector" aria-label="阅读辅助">
    <div className="knowledge-heading">
      <div className="assistance-tabs" id="assistance-tabs" role="tablist" aria-label="阅读辅助" ref={tabList}>
        {tools.map(({id, label, Icon},index) =>
          <button key={id} id={'tab-'+id} type="button" role="tab" aria-selected={active===id} tabIndex={active===id ? 0 : -1}
            aria-controls={'panel-'+id} onKeyDown={event=>moveTab(event,index)} onClick={()=>select(id)}>
            <Icon size={17} strokeWidth={1.8} aria-hidden="true"/>{id==='citations' && showingMap ? '依据' : label}
          </button>)}
      </div>
      <button type="button" aria-label={open?'收起阅读辅助':'展开阅读辅助'} title={open?'收起阅读辅助':'展开阅读辅助'}
        aria-expanded={open} aria-controls="assistance-tabs knowledge-evidence" onClick={onToggle}><ToggleIcon size={17}/></button>
    </div>
    <div id="knowledge-evidence">
      <div id="panel-citations" ref={citationPanel} role="tabpanel" aria-labelledby="tab-citations" hidden={active!=='citations'}>{children}</div>
      <div id="panel-reports" role="tabpanel" aria-labelledby="tab-reports" hidden={active!=='reports'}>
        {reportVisited && <Suspense fallback={<p className="knowledge-empty" role="status">正在打开对话…</p>}>
          <SurveyChat jobId={jobId} {...chatProps}/>
        </Suspense>}
      </div>
    </div>
  </aside>
}
