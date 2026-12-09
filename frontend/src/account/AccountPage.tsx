import {useEffect, useState, type ReactNode} from 'react'
import {BookOpen, FolderOpen, NotebookPen, Plus, UserRound, Workflow} from 'lucide-react'
import {indexPath, type NoteItem} from '../reading/notes/notebook'
import {NoteCard, ImportNotes} from './NoteCards'
import {Link, NavigationBar} from '../explore/Shell'
import {pageTitle} from '../brand'
import {navigate, urlFor} from '../explore/data'
import {useApi} from '../useApi'
import {PERSONAL_WORKBENCHES_API, workbenchUrl, type PersonalWorkbenchCard} from '../workbench/types'
import {SignOut} from './AccountAccess'
import CreateWorkbench from './CreateWorkbench'
import ManageRecent, {RecentMenu, type RecentItem, type RecentManagement} from './ManageRecent'
import {platformUser} from './session'
import './account-page.css'

const accountUrl = '/?account=1'
const recentLimit = 5
const dateFormat = new Intl.DateTimeFormat('zh-CN', {dateStyle:'medium'})

type Reading = {jobId:string; paperId:string | null; title:string; description?:string; openedAt:string}

function dateLabel(value:string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : dateFormat.format(date)
}

function RecentSection<T>({id, title, action, empty, items, error, retry, render}: {
  id:string; title:string; action:ReactNode; empty:ReactNode; items:T[] | undefined;
  error?:string; retry:()=>void; render:(item:T)=>ReactNode
}) {
  const [showAll, setShowAll] = useState(false)
  const shown = showAll ? items : items?.slice(0,recentLimit)
  return <section className="account-recent" aria-labelledby={id}>
    <header className="account-section-header">
      <h2 id={id}>{title}</h2>
      {action}
    </header>
    {error ? <div className="account-empty">
      <p role="alert">{error}</p><button type="button" className="account-text-button" onClick={retry}>重试</button>
    </div> : !shown ? <div className="account-empty" role="status"><p>正在读取…</p></div>
      : shown.length ? <ul className="account-recent-grid">{shown.map(render)}</ul>
        : <div className="account-empty">{empty}</div>}
    {(items?.length ?? 0) > recentLimit && <button type="button" className="account-text-button account-see-all"
      aria-expanded={showAll} onClick={() => setShowAll(value => !value)}>{showAll ? '收起' : '查看更多'}</button>}
  </section>
}

function RecentCard({item, href, date, detail, onManage}: {
  item:RecentItem; href:string; date:string; detail:string; onManage:(management:RecentManagement)=>void
}) {
  const {title,kind} = item
  const Icon = kind === 'workbench' ? Workflow : BookOpen
  return <li className="account-recent-item">
    <Link href={href} className="account-recent-card" data-kind={kind}>
      <span className="account-recent-icon"><Icon size={21} aria-hidden="true"/></span>
      <h3 title={title}>{title}</h3>
      <p>{[dateLabel(date),detail].filter(Boolean).join(' · ')}</p>
    </Link>
    <RecentMenu item={item} onManage={onManage}/>
  </li>
}

export default function AccountPage() {
  const username = platformUser()
  const [creating,setCreating] = useState(false)
  const [management,setManagement] = useState<RecentManagement>()
  const workbenches = useApi<PersonalWorkbenchCard[]>(PERSONAL_WORKBENCHES_API)
  const reading = useApi<{items:Reading[]}>('/api/reading-history')
  const notebooks = useApi<NoteItem[]>(indexPath)
  useEffect(() => { document.title = pageTitle('个人中心') }, [])

  return <div className="ex-app">
    <NavigationBar items={[{label:'知识地图',href:'/'}, {label:'个人中心'}]} back="/"/>
    <main className="account-page">
      <div className="account-content">
        <section className="account-profile" aria-labelledby="account-title">
          <div className="account-avatar"><UserRound size={25} aria-hidden="true"/></div>
          <h1 id="account-title">个人中心</h1>
          <SignOut username={username}/>
        </section>

        <RecentSection id="recent-workbenches" title="最近的工作台" items={workbenches.data} error={workbenches.error} retry={workbenches.retry}
          action={<button type="button" className="account-action account-action-primary" onClick={() => setCreating(true)}>
            <Plus size={17} aria-hidden="true"/>创建我的工作台
          </button>}
          empty={<><FolderOpen size={21} aria-hidden="true"/><p>导入一份综述清单，按主题浏览文献。</p></>}
          render={item => <RecentCard key={item.id} item={{id:item.id,kind:'workbench',title:item.title,description:item.description}}
            href={workbenchUrl(item.id)} onManage={setManagement}
            date={item.createdAt} detail={[
              item.topicCount ? `${item.topicCount} 个主题` : '',
              item.paperCount ? `${item.paperCount} 篇综述` : '暂无综述',
              item.attachmentCount ? `${item.attachmentCount} 个附件` : '',
            ].filter(Boolean).join(' · ')}/>}/>

        <RecentSection id="recent-readings" title="最近的综述精读" items={reading.data?.items} error={reading.error} retry={reading.retry}
          action={<a className="account-action account-action-secondary" href={urlFor('/reader.html',{upload:1,from:accountUrl})}>
            <BookOpen size={17} aria-hidden="true"/>精读综述
          </a>}
          empty={<><BookOpen size={21} aria-hidden="true"/><p>上传一篇 PDF，从原文开始精读。</p></>}
          render={item => <RecentCard key={item.jobId} item={{id:item.jobId,kind:'reading',title:item.title,description:item.description}}
            date={item.openedAt} onManage={setManagement}
            href={urlFor('/reader.html',{surveyId:item.paperId,job:item.jobId,from:accountUrl})}
            detail={item.paperId ? '馆藏综述' : '上传的 PDF'}/>}/>

        <RecentSection id="my-notebooks" title="我的笔记" items={notebooks.data} error={notebooks.error} retry={notebooks.retry}
          action={<ImportNotes readings={reading.data?.items??[]} notes={notebooks.data??[]} onDone={notebooks.retry}/>}
          empty={<><NotebookPen size={21} aria-hidden="true"/><p>在 PDF 中摘录或写笔记，内容会自动保存在这里。</p></>}
          render={item => <NoteCard key={item.job+item.version} item={item} date={dateFormat.format(Number(item.updated))}/>}/>
      </div>
    </main>
    {creating && <CreateWorkbench username={username} onCancel={() => setCreating(false)} onCreated={id => {
      setCreating(false)
      navigate(workbenchUrl(id))
    }}/>}
    {management && <ManageRecent management={management} username={username} onCancel={() => setManagement(undefined)} onDone={() => {
      const list = management.item.kind === 'workbench' ? workbenches : reading
      setManagement(undefined)
      list.retry()
    }}/>}
  </div>
}
