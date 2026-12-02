import { lazy, useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, BookOpen, Layers, Paperclip } from 'lucide-react'
import { pageTitle } from '../brand'
import AtlasGuide from '../explore/AtlasGuide'
import { AtlasMapFrame } from '../explore/AtlasMap'
import { flattenTopics, replaceLocation, type Topic } from '../explore/data'
import ExploreLayout from '../explore/ExploreLayout'
import { Link, LoadState, NavigationBar, useExplorePanels, type Crumb } from '../explore/Shell'
import SidePanel, { type SidePanelControls } from '../explore/SidePanel'
import { workbenchUrl, type PersonalWorkbenchDetail } from './types'
import usePersonalWorkbench from './usePersonalWorkbench'
import WorkbenchPlanSelection from './WorkbenchPlanSelection'
import './workbench-map.css'

const accountHref = '/?account=1'
const directoryLabel = '工作台目录'
const loadTopic = () => import('./WorkbenchTopic')
const WorkbenchTopic = lazy(loadTopic)
const han = /\p{Script=Han}/u
const attachmentSize = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 1})
const emptyTopics: Topic[] = []

function bubbleTopicLabel(topic: Topic) {
  const translated = topic.nameZh.match(/[(（]([^()（）]+)[)）]\s*$/u)?.[1].trim()
  const label = translated && han.test(translated) ? translated : topic.nameZh.trim()
  const limit = han.test(label) ? 13 : 22
  const characters = Array.from(label)
  if (characters.length <= limit) return label
  const prefix = characters.slice(0, limit - 1).join('')
  const breakAt = prefix.lastIndexOf(' ')
  return (breakAt > limit / 2 ? prefix.slice(0, breakAt) : prefix) + '…'
}

type Preparation = Pick<ReturnType<typeof usePersonalWorkbench>, 'organization' | 'submitting' | 'actionError' | 'retryPreparation'>

function Overview({workbench, topics, sourceUrl, directoryBlocked, topicHref, activeId, onHighlight, preparation, ...side}: SidePanelControls & {
  workbench: PersonalWorkbenchDetail
  topics: Topic[]
  sourceUrl: string | null
  directoryBlocked: boolean
  preparation: Preparation
  topicHref: (id: string) => string
  activeId: string | null
  onHighlight: (id: string | null) => void
}) {
  const {description, instructions, guide, attachments = []} = workbench
  const {organization, submitting, actionError, retryPreparation} = preparation
  const preparationFailed = !submitting && organization === 'failed'
  const semanticDirectory = workbench.organization === 'semantic' || Boolean(sourceUrl && !directoryBlocked)
  const preparingGuide = !guide && !directoryBlocked && (submitting || organization === 'queued' || organization === 'running')
  const guideUnavailable = !guide && !directoryBlocked && workbench.directoryReady && preparationFailed
  const planConfirmed = Boolean(workbench.selectedPlanId)

  function showOverview() {
    if (!side.sideOpen) side.onToggleSide()
    requestAnimationFrame(() => {
      const overview = document.getElementById('ex-side-pane')
      overview?.focus({preventScroll: true})
      overview?.scrollIntoView({block: 'start'})
    })
  }

  const materials = <>
      <div className="ex-workbench-information">
        {description && <p className="ex-workbench-description">{description}</p>}
        <dl><div><dt>综述</dt><dd>{workbench.paperCount} 篇</dd></div>
          {!directoryBlocked && <div><dt>主题</dt><dd>{workbench.topicCount} 个</dd></div>}</dl>
        {sourceUrl && <a href={sourceUrl} className="ex-workbench-source" target="_blank" rel="noreferrer">
          GitHub 清单 <ArrowUpRight size={14} aria-hidden="true"/>
        </a>}
      </div>
      {instructions && <section className="ex-workbench-materials" aria-labelledby="workbench-instructions">
        <h3 id="workbench-instructions">整理要求</h3>
        <p>{instructions}</p>
      </section>}
      {attachments.length > 0 && <section className="ex-workbench-materials" aria-labelledby="workbench-attachments">
        <h3 id="workbench-attachments">附件</h3>
        <ul className="ex-workbench-attachments">{attachments.map(attachment => {
          const size = attachment.size >= 1024 * 1024
            ? attachmentSize.format(attachment.size / (1024 * 1024)) + ' MB'
            : attachment.size >= 1024 ? attachmentSize.format(attachment.size / 1024) + ' KB' : attachment.size + ' B'
          return <li key={attachment.id}>
            <Paperclip size={15} aria-hidden="true"/><span>{attachment.name}</span><small>{size}</small>
          </li>
        })}</ul>
      </section>}
  </>

  const emptyState = directoryBlocked
    ? <div className="ex-state ex-workbench-empty">
        {preparationFailed ? <>
          <p role="alert">{workbench.organizationError || '暂时无法生成知识地图。'}</p>
          <button type="button" onClick={retryPreparation}>重试生成</button>
        </> : <p role="status">{planConfirmed
          ? '正在按已选方案归类综述并生成导读，完成后会自动显示知识地图。'
          : '正在根据综述资料准备目录方案。'}</p>}
        {actionError && <p role="alert">{actionError}</p>}
      </div>
    : <div className="ex-state ex-workbench-empty">
        <p role="status">暂未从已保存的资料中识别到综述条目。</p>
        <button type="button" aria-controls="ex-side-pane" onClick={showOverview}>查看工作台资料</button>
      </div>

  return <AtlasMapFrame taxonomy={{totalPapers: workbench.paperCount, topics}}
    title={workbench.title} chartLabel="工作台综述气泡图" topicHref={topicHref} topicLabel={bubbleTopicLabel}
    countLabel="综述篇数" activeId={activeId} countFooter={semanticDirectory ? '每篇综述归入一个主要主题。' : undefined}
    emptyState={emptyState} onHighlight={onHighlight} loadDomain={loadTopic}>
    {guide && !directoryBlocked ? <AtlasGuide {...side} title="主题导读" intro={guide.intro}
      sections={guide.sections.map((section, index) => ({...section,id:'workbench-guide-' + index}))}>
        <details className="ex-workbench-guide-materials"><summary>工作台资料</summary>{materials}</details>
      </AtlasGuide> : <SidePanel {...side} className="ex-workbench-inspector"
        title={preparingGuide || guideUnavailable ? '主题导读' : '工作台概览'} icon={preparingGuide || guideUnavailable ? BookOpen : Layers}>
        {preparingGuide && <p className="ex-workbench-guide-status" role="status">{actionError || '正在生成主题导读。'}</p>}
        {guideUnavailable && <div className="ex-workbench-guide-status">
          <p role="status">暂时无法生成主题导读。</p>
          {actionError && <p role="alert">{actionError}</p>}
          <button type="button" onClick={retryPreparation}>重试生成导览</button>
        </div>}
        {materials}
      </SidePanel>}
  </AtlasMapFrame>
}

export default function PersonalWorkbench({id, url}: {id: string; url: URL}) {
  const result = usePersonalWorkbench(id)
  const data = result.data
  const sourceUrl = data?.sourceUrl?.startsWith('https://github.com/') ? data.sourceUrl : null
  const directoryReady = data?.directoryReady ?? (data?.organization === 'semantic')
  const awaitingSelection = result.organization === 'awaiting_selection'
  const directoryBlocked = Boolean(data?.paperCount && (data.directoryReady === false || (sourceUrl && !directoryReady) || awaitingSelection))
  const displayedTopics = !directoryBlocked && data ? data.topics : emptyTopics
  const panels = useExplorePanels()
  const {desktop, directoryOpen, setDirectoryOpen, sideOpen, setSideOpen, onToggleSide} = panels
  const [highlightedId, setHighlightedId] = useState<string | null>(null)
  const topics = useMemo(() => flattenTopics(displayedTopics), [displayedTopics])
  const requestedTopicId = url.searchParams.get('topicId')
  const requested = topics.get(requestedTopicId ?? '')
  const topic = requested?.parentId ? topics.get(requested.parentId) : requested
  const focus = url.searchParams.get('focus')
  const child = topic?.children.find(item => item.id === focus || item.id === requested?.id)
  const homeHref = workbenchUrl(id)
  const topicHref = (topicId: string) => {
    const parentId = topics.get(topicId)?.parentId
    return parentId ? workbenchUrl(id, parentId, topicId) : workbenchUrl(id, topicId)
  }
  const crumbs: Crumb[] = [{label: '个人中心', href: accountHref}, {label: data?.title ?? '我的工作台', href: topic ? homeHref : undefined}]
  if (topic) crumbs.push({label: topic.nameZh, href: child ? topicHref(topic.id) : undefined})
  if (child) crumbs.push({label: child.nameZh})
  const title = topic?.nameZh ?? data?.title ?? '我的工作台'
  const staleSelection = (requestedTopicId !== null && !topic) || (focus !== null && focus !== child?.id)
  const refreshedHref = staleSelection ? workbenchUrl(id, topic?.id, child?.id) : undefined
  const showSide = useCallback(() => setSideOpen(true), [setSideOpen])

  useEffect(() => { document.title = pageTitle(title) }, [title])
  useEffect(() => { setHighlightedId(null) }, [url.href])
  useEffect(() => {
    if (data && !directoryBlocked && refreshedHref && location.href === url.href) replaceLocation(refreshedHref)
  }, [data, directoryBlocked, refreshedHref, url.href])

  return <div className="ex-app ex-personal-workbench">
    <NavigationBar showSearch={false} items={crumbs} back={topic ? homeHref : accountHref} directoryLabel={directoryLabel}
      directory={!desktop && data && !awaitingSelection ? () => setDirectoryOpen(!directoryOpen) : undefined} directoryOpen={directoryOpen}/>
    {data && awaitingSelection ? <WorkbenchPlanSelection plans={data.plans ?? []} submitting={result.submitting}
      error={result.actionError} confirmPlan={result.confirmPlan} reload={result.reload}/> : data ? <ExploreLayout panels={panels} directory={{
      roots: displayedTopics,
      selected: child?.id ?? topic?.id,
      home: !topic,
      homeHref,
      homeLabel: '工作台地图',
      directoryLabel,
      topicHref,
      highlightedId: topic ? null : highlightedId,
      onHighlight: topic ? undefined : setHighlightedId,
    }}>
      {topic ? <WorkbenchTopic key={topic.id} workbench={data} topic={topic} child={child}
        sideOpen={sideOpen} onToggleSide={onToggleSide} showSide={showSide} desktop={desktop}/>
        : <Overview workbench={data} topics={displayedTopics} sourceUrl={sourceUrl} directoryBlocked={directoryBlocked}
          topicHref={topicHref} activeId={highlightedId} onHighlight={setHighlightedId} preparation={result}
          sideOpen={sideOpen} onToggleSide={onToggleSide}/>}
    </ExploreLayout> : <main>
      <LoadState {...result} label="正在读取工作台…" errorLabel="无法读取工作台。"/>
      {result.error && <div className="ex-state"><Link href={accountHref}>返回个人中心</Link></div>}
    </main>}
  </div>
}
