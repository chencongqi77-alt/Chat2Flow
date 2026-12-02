import { memo, useLayoutEffect, useMemo, useRef } from 'react'
import {
  Background, Handle, Panel, Position, ReactFlow, ReactFlowProvider, getViewportForBounds,
  useReactFlow, useViewportStore, type Edge, type Node, type NodeProps, type Viewport, type XYPosition,
} from '@xyflow/react'
import { ArrowUpRight, ChevronRight, FileText } from 'lucide-react'
import '@xyflow/react/style.css'
import { readerUrl, type Paper, type Topic } from './data'
import './local-topic-tree.css'
import GraphViewTools from '../GraphViewTools'
import {nodeDragThreshold, paperNodeKey, useDraggableNodes} from '../graphInteractions'

type TreePaper = Pick<Paper, 'id' | 'title' | 'year'> & Partial<Pick<Paper, 'url' | 'pdf'>>
type PaperInteraction = {returnHref: string; onSelectPaper?: never; selectedPaperId?: never}
  | {returnHref?: never; onSelectPaper: (id: string) => void; selectedPaperId?: string}
type Props = PaperInteraction & {
  topic: Topic
  expandedId: string | null
  onToggleTopic: (id: string) => void
  papers?: TreePaper[]
  error?: string
  onRetry?: () => void
}

type TopicData = { kind: 'root'; topic: Topic; onActivate?: () => void }
  | { kind: 'child'; topic: Topic; expanded: boolean; onActivate: () => void }
type PaperData = {kind: 'paper'; paper: TreePaper; topicId: string}
  & ({href: string; onSelect?: never; selected?: never}
  | {href?: never; onSelect: (id: string) => void; selected: boolean})
type NoticeData = { kind: 'notice'; message: string; retry?: () => void }
type TreeNode = Node<TopicData | PaperData | NoticeData, 'local'>
const childSize = { width: 192, height: 46 }
const paperSize = { width: 270, height: 67 }
const columnGap = 40
const childRowStep = 56
const paperRowStep = 74
const minReadingZoom = .67
const viewPadding = { top: '20px', right: '16px', bottom: '58px', left: '16px' } as const

function PaperCard({paper, href, onSelect, selected}: PaperData) {
  const card = <>
    <span className="local-paper-meta"><FileText size={13}/>{paper.year || '年份未知'}{onSelect ? <ChevronRight size={13}/> : <ArrowUpRight size={13}/>}</span>
    <strong>{paper.title}</strong>
  </>
  return onSelect
    ? <button type="button" className="local-topic-node local-topic-paper" data-paper={paper.id}
        aria-label={'预览 ' + paper.title} title={paper.title} aria-current={selected || undefined}
        aria-controls="ex-side-pane" onClick={() => onSelect(paper.id)}>{card}</button>
    : <a className="local-topic-node local-topic-paper" data-paper={paper.id} href={href}
        aria-label={'阅读 ' + paper.title} title={paper.title} draggable={false}>{card}</a>
}

const TreeCard = memo(function TreeCard({data}: NodeProps<TreeNode>) {
  return <>
    {data.kind !== 'root' && <Handle type="target" position={Position.Left}/>}
    {data.kind === 'root' || data.kind === 'child' ? (
      data.kind === 'root' && !data.onActivate
        ? <div className="local-topic-node local-topic-root" data-topic={data.topic.id}><strong>{data.topic.nameZh}</strong><small>{data.topic.paperCount} 篇综述</small></div>
        : <button type="button" data-topic={data.topic.id} className={'local-topic-node local-topic-' + data.kind}
            aria-expanded={data.kind === 'child' ? data.expanded : undefined} onClick={data.onActivate}>
            <strong>{data.topic.nameZh}</strong><small>{data.topic.paperCount} 篇{data.kind === 'root' ? '综述' : ''}</small>
            {data.kind === 'child' && <ChevronRight size={15} aria-hidden="true"/>}
          </button>
    ) : data.kind === 'paper' ? <PaperCard {...data}/> : <div className="local-topic-node local-topic-notice" role={data.retry ? 'alert' : 'status'}>
      <span>{data.message}</span>{data.retry && <button type="button" className="nodrag" onClick={data.retry}>重试</button>}
    </div>}
    {(data.kind === 'root' || data.kind === 'child') && <Handle type="source" position={Position.Right}/>}
  </>
})
const nodeTypes = { local: TreeCard }
const positionKey = (node:TreeNode) => node.data.kind==='paper' ? paperNodeKey(node.data.topicId,node.data.paper.id) : node.id
const motion = () => matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 170

type Box = { id?: string; position: XYPosition; width?: number; height?: number }
function bounds(boxes: Box[]) {
  const x = Math.min(...boxes.map(n => n.position.x)), y = Math.min(...boxes.map(n => n.position.y))
  return {
    x, y,
    width: Math.max(...boxes.map(n => n.position.x + (n.width ?? 0))) - x,
    height: Math.max(...boxes.map(n => n.position.y + (n.height ?? 0))) - y,
  }
}

function TopicCanvas({topic, expandedId, onToggleTopic, papers, returnHref, onSelectPaper, selectedPaperId, error, onRetry}: Props) {
  const canvas = useRef<HTMLDivElement>(null)
  const width = useViewportStore(s => s.width), height = useViewportStore(s => s.height)
  const zoom = useViewportStore(s => s.transform[2])
  const { getViewport, setViewport, zoomIn, zoomOut, viewportInitialized } = useReactFlow<TreeNode>()
  const readingHeight = Math.max(1, height - 72)

  const layout = useMemo(() => {
    const nodes: TreeNode[] = [], edges: Edge[] = [], family: Box[] = []
    function add(id: string, data: TreeNode['data'], x: number, y: number, size: {width: number; height: number}, parent?: string) {
      const node: TreeNode = { id, type: 'local', data, position: {x,y}, ...size,
        measured: size, draggable: data.kind !== 'notice' }
      nodes.push(node)
      if (parent) edges.push({id: parent + '--' + id, source:parent, target:id, type:'smoothstep', selectable:false, className:data.kind === 'paper' ? 'local-paper-edge' : undefined})
      return node
    }

    function addPapers(branch: TreeNode, count: number) {
      family.push(branch)
      const x = branch.position.x + (branch.width ?? childSize.width) + columnGap
      const middle = branch.position.y + (branch.height ?? childSize.height) / 2
      const totalRows = papers?.length ?? count
      const branchHeight = paperSize.height + (totalRows - 1) * paperRowStep
      const rowsToFrame = branchHeight * minReadingZoom <= readingHeight
        ? totalRows : Math.max(1, Math.floor(readingHeight / paperRowStep))
      // Center a branch that fits on screen. Anchor longer lists near their first papers.
      const anchorRow = totalRows <= rowsToFrame ? Math.max(0, (totalRows - 1) / 2) : Math.min(2, rowsToFrame - 1)
      const firstY = middle - anchorRow * paperRowStep - paperSize.height / 2
      if (papers?.length) {
        papers.forEach((paper, i) => {
          const action = onSelectPaper
            ? {onSelect: onSelectPaper, selected: paper.id === selectedPaperId}
            : {href: readerUrl(paper, branch.id, returnHref ?? '/')}
          const node = add('paper:' + paper.id, {kind:'paper', paper, topicId:branch.id, ...action},
            x, firstY + i * paperRowStep, paperSize, branch.id)
          if (i < rowsToFrame) family.push(node)
        })
      } else {
        const message = error ? '文献读取失败' : !papers ? '正在读取文献…' : '该主题暂无综述'
        const notice = add('notice:' + branch.id, {kind:'notice', message, retry:error ? onRetry : undefined},
          x, middle - childSize.height / 2, {width:paperSize.width,height:childSize.height}, branch.id)
        family.push(notice)
        // Frame the incoming branch immediately, without moving again when the request finishes.
        if (!papers && !error && totalRows > 0) {
          family.push({position:{x, y:firstY}, width:paperSize.width, height:paperSize.height + (rowsToFrame - 1) * paperRowStep})
        }
      }
    }
    const rootSize = {width: 144, height: onSelectPaper ? 76 : 62}
    const center = (Math.max(1, topic.children.length) - 1) * childRowStep / 2 + childSize.height / 2
    const root = add(topic.id, {kind:'root', topic, onActivate:expandedId && expandedId !== topic.id ? () => onToggleTopic(expandedId) : undefined},
      0, center - rootSize.height / 2, rootSize)
    if (expandedId === topic.id) addPapers(root, topic.paperCount)
    for (const [index, child] of topic.children.entries()) {
      const isOpen = child.id === expandedId
      const branch = add(child.id, {kind:'child', topic:child, expanded:isOpen, onActivate:() => onToggleTopic(child.id)},
        rootSize.width + columnGap, index * childRowStep, childSize, topic.id)
      if (isOpen) addPapers(branch, child.paperCount)
    }
    return {nodes, edges, family}
  }, [topic, expandedId, onToggleTopic, papers, returnHref, onSelectPaper, selectedPaperId, error, onRetry, readingHeight])

  const {nodes,onNodesChange,resetPositions} = useDraggableNodes(layout.nodes,positionKey)
  const familyBoxes = useMemo(() => {
    const byId = new Map(nodes.map(node => [node.id,node]))
    return layout.family.map(box => box.id ? byId.get(box.id)! : box)
  },[layout.family,nodes])

  const previousView = useRef<{topicId: string; expandedId: string | null; width: number; height: number; anchorX: number} | null>(null)
  const overview = useRef<{view: Viewport; width: number; height: number} | null>(null)
  useLayoutEffect(() => {
    if (!viewportInitialized || !width || !height || !canvas.current) return
    const previous = previousView.current
    const sameBranch = previous?.topicId === topic.id && previous.expandedId === expandedId
    if (sameBranch && previous.width === width && previous.height === height) return
    const pageCenter = document.documentElement.clientWidth / 2
    const anchorX = Math.max(0, Math.min(width, pageCenter - canvas.current.getBoundingClientRect().left))
    previousView.current = {topicId:topic.id, expandedId, width, height, anchorX}
    const current = getViewport()
    if (sameBranch && previous.height === height) {
      // Preserve the point being read on screen even when only the left edge moves.
      void setViewport({...current, x:current.x + anchorX - previous.anchorX}, {duration:0})
      return
    }
    const initial = !previous
    const duration = initial ? 0 : motion()
    if (previous && !previous.expandedId && expandedId) overview.current = {view:current, width, height}

    if (!expandedId) {
      const saved = overview.current
      overview.current = null
      if (saved && saved.width === width && saved.height === height) {
        void setViewport(saved.view, {duration})
        return
      }
      const box = bounds(nodes)
      const fit = getViewportForBounds(box, width, height, .25, 1.1, viewPadding)
      const z = Math.min((width - 32) / box.width, Math.max(.75, fit.zoom))
      // Start tall overviews at the first branch, leaving later rows reachable by panning.
      const y = Math.max(20, (height - 38 - box.height * z) / 2) - box.y * z
      void setViewport({x:(width - box.width * z) / 2 - box.x * z, y, zoom:z}, {duration})
      return
    }

    const full = bounds([...nodes, ...familyBoxes])
    const family = bounds(familyBoxes)
    const withRoot = bounds([nodes[0], ...familyBoxes])
    const top = 20, bottom = 52, gutter = 16
    const roomX = width - 2 * gutter, roomY = height - top - bottom
    const desiredZoom = initial ? 1.05 : current.zoom
    const fullZoom = roomX / full.width
    const fitPreviewTree = Boolean(onSelectPaper) && fullZoom >= minReadingZoom
    const widthZoom = fitPreviewTree ? fullZoom : roomX / family.width
    const z = Math.max(.25, Math.min(desiredZoom, widthZoom, Math.max(minReadingZoom, roomY / family.height)))
    // Frame each axis independently. A tall tree can retain its full horizontal context.
    const horizontal = fitPreviewTree || full.width * z <= roomX ? full : family
    const vertical = full.height * z <= roomY ? full : withRoot.height * z <= roomY ? withRoot : family
    const centerX = (width - horizontal.width * z) / 2 - horizontal.x * z
    const centerY = top + (roomY - vertical.height * z) / 2 - vertical.y * z
    const x = initial ? centerX : Math.max(gutter - horizontal.x * z,
      Math.min(width - gutter - (horizontal.x + horizontal.width) * z, current.x))
    const y = initial ? centerY : Math.max(top - vertical.y * z,
      Math.min(height - bottom - (vertical.y + vertical.height) * z, current.y))
    void setViewport({x, y, zoom:z}, {duration})
  }, [topic.id, expandedId, width, height, viewportInitialized, nodes, familyBoxes, getViewport, setViewport, onSelectPaper])

  // The explicit overview can fit every leaf, even when the initial reading view only frames the start.
  const fitted = useMemo(() => getViewportForBounds(bounds(nodes), width, height, .001, 1.1, viewPadding),
    [nodes, width, height])
  const minZoom = Math.min(.25, fitted.zoom)

  return <ReactFlow<TreeNode> ref={canvas} className="ex-local-graph local-topic-tree" aria-label="领域分类树"
    nodes={nodes} edges={layout.edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange}
    minZoom={minZoom} maxZoom={2.25} nodeDragThreshold={nodeDragThreshold} nodesConnectable={false}
    nodesFocusable={false} edgesFocusable={false} elementsSelectable={false} deleteKeyCode={null} zoomOnDoubleClick={false}>
    <Background color="#d1d1d1" gap={18} size={1}/>
    <Panel position="bottom-left">
      <GraphViewTools zoom={zoom} minZoom={minZoom} maxZoom={2.25}
        onZoomOut={() => void zoomOut({duration:motion()})} onZoomIn={() => void zoomIn({duration:motion()})}
        onFit={() => void setViewport(fitted, {duration:motion()})} onReset={() => {
          overview.current = null
          previousView.current = null
          resetPositions()
        }}/>
    </Panel>
  </ReactFlow>
}

export default function LocalTopicTree(props: Props) {
  return <ReactFlowProvider><TopicCanvas {...props}/></ReactFlowProvider>
}
