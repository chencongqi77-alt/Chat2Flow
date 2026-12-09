import {lazy, Suspense, useRef, useState, type KeyboardEvent, type ReactNode, type Ref} from 'react'
import {BookOpen, MessagesSquare, NotebookPen, PanelRightClose, PanelRightOpen} from 'lucide-react'
import type {SurveyChatProps} from '../chat/SurveyChat'

const SurveyChat = lazy(() => import('../chat/SurveyChat'))
const allTools = [
  {id:'citations', label:'引用', Icon:BookOpen},
  {id:'notes', label:'笔记', Icon:NotebookPen},
  {id:'chat', label:'AI 对话', Icon:MessagesSquare},
] as const
export type AssistanceTab = typeof allTools[number]['id']

export default function ReadingAssistance({jobId, active, onSelect, open, onToggle, citationPanel, showingArchitecture, chatProps, children, notebook}: {
  notebook:ReactNode
  jobId:string; active:AssistanceTab; onSelect:(value:AssistanceTab)=>void
  chatProps:Omit<SurveyChatProps,'jobId'>
  open:boolean; onToggle:()=>void; citationPanel:Ref<HTMLDivElement>; showingArchitecture?:boolean; children:ReactNode
}) {
  const tabList = useRef<HTMLDivElement>(null)
  const tools=allTools.filter(t=>!showingArchitecture||t.id!=='notes')
  const [chatVisited,setChatVisited] = useState(active === 'chat')
  // A PDF selection can open chat without a tab click. Keep its draft mounted.
  if(active==='chat'&&!chatVisited)setChatVisited(true)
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
      <div className="assistance-tabs" id="assistance-tabs" role="tablist" aria-label="阅读辅助" ref={tabList}>
        {tools.map(({id, label, Icon},index) =>
          <button key={id} id={'tab-'+id} type="button" role="tab" aria-selected={active===id} tabIndex={active===id ? 0 : -1}
            aria-controls={'panel-'+id} onKeyDown={event=>moveTab(event,index)} onClick={()=>onSelect(id)}>
            <Icon size={17} strokeWidth={1.8} aria-hidden="true"/>{id==='citations' && showingArchitecture ? '架构解读' : label}
          </button>)}
      </div>
      <button type="button" aria-label={open?'收起阅读辅助':'展开阅读辅助'} title={open?'收起阅读辅助':'展开阅读辅助'}
        aria-expanded={open} aria-controls="assistance-tabs knowledge-evidence" onClick={onToggle}><ToggleIcon size={17}/></button>
    </div>
    <div id="knowledge-evidence">
      <div id="panel-notes" role="tabpanel" aria-labelledby="tab-notes" hidden={active!=='notes'}>{notebook}</div>
      <div id="panel-citations" ref={citationPanel} role="tabpanel" aria-labelledby="tab-citations" hidden={active!=='citations'}>{children}</div>
      <div id="panel-chat" role="tabpanel" aria-labelledby="tab-chat" hidden={active!=='chat'}>
        {chatVisited && <Suspense fallback={<p className="knowledge-empty" role="status">正在打开对话…</p>}>
          <SurveyChat jobId={jobId} {...chatProps}/>
        </Suspense>}
      </div>
    </div>
  </aside>
}
