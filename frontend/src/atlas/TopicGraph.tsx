import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  Background, Handle, Panel, Position, ReactFlow, ReactFlowProvider, getViewportForBounds,
  useReactFlow, useViewportStore, type BuiltInEdge, type Node, type NodeProps, type OnNodesChange, type XYPosition,
} from '@xyflow/react'
import { ChevronRight } from 'lucide-react'
import GraphViewTools from '../GraphViewTools'
import {nodeDragThreshold} from '../graphInteractions'
import { parentById, topicById, topics } from './catalog'
import { topicColors } from '../explore/data'
import '@xyflow/react/style.css'
import './graph.css'

type Props = { topicId: string | null; onSelectTopic: (id: string | null) => void }
type Offsets = Record<string, XYPosition>
type SurveyNode = Node<{
  label: string; level: 'root' | 'primary' | 'leaf'; color: string; expanded: boolean; active?: boolean
}, 'survey'>
type Layout = { nodes: SurveyNode[]; edges: BuiltInEdge[]; positions: Map<string, XYPosition> }

const rootId = 'root'
const storageKey = 'javacam.survey-tree.offsets.v1'
const colorByTopic = new Map(topics.map((topic, i) => [topic.id, topicColors[i % topicColors.length]]))
export function topicColor(id: string) {
  return colorByTopic.get(parentById.get(id) ?? id) ?? '#d9d9d9'
}
const minZoom = 0.04
const maxZoom = 2.25
const padding = { top: '18px', right: '16px', bottom: '54px', left: '16px' } as const

function readOffsets(): Offsets {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
    return Object.fromEntries(Object.entries(saved).filter(([id, value]) => {
      const p = value as XYPosition | null
      return (id === rootId || topicById.has(id)) && p && Number.isFinite(p.x) && Number.isFinite(p.y)
    })) as Offsets
  } catch { return {} }
}

function saveOffsets(offsets: Offsets) {
  try {
    if (Object.keys(offsets).length) localStorage.setItem(storageKey, JSON.stringify(offsets))
    else localStorage.removeItem(storageKey)
  } catch { /* Browsing still works when storage is unavailable. */ }
}

function motionDuration() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 220
}

function layoutTree(open: Set<string>, size: 'small' | 'medium' | 'large'): Layout {
  const [rootWidth, primaryWidth, leafWidth, gap] = size === 'small' ? [36, 152, 180, 27]
    : size === 'medium' ? [42, 185, 215, 42] : [48, 228, 256, 74]
  const primaryX = rootWidth + gap
  const leafX = primaryX + primaryWidth + gap
  const primaryHeight = 40, leafHeight = size === 'small' ? 42 : 35, rowGap = 9, leafGap = 7
  const nodes: SurveyNode[] = [], edges: BuiltInEdge[] = []
  const positions = new Map<string, XYPosition>()

  function add(id: string, label: string, level: SurveyNode['data']['level'], color: string,
    x: number, y: number, width: number, height: number, parent?: string) {
    const position = { x, y }
    nodes.push({ id, type: 'survey', width, height, measured: { width, height }, position, dragHandle: '.survey-node',
      data: { label, level, color, expanded: open.has(id) } })
    positions.set(id, position)
    if (parent) edges.push({ id: `${parent}--${id}`, source: parent, target: id,
      type: 'smoothstep', pathOptions: { borderRadius: 7 }, domAttributes: { 'aria-hidden': true } })
  }

  let y = 0
  if (open.has(rootId)) topics.forEach(topic => {
    const children = open.has(topic.id) ? topic.children ?? [] : []
    const groupHeight = Math.max(primaryHeight, children.length * (leafHeight + leafGap) - leafGap)
    const color = topicColor(topic.id)
    add(topic.id, topic.name_zh, 'primary', color, primaryX, y + (groupHeight - primaryHeight) / 2,
      primaryWidth, primaryHeight, rootId)
    children.forEach((child, i) => add(child.id, child.name_zh, 'leaf', color, leafX,
      y + (groupHeight - children.length * (leafHeight + leafGap) + leafGap) / 2 + i * (leafHeight + leafGap), leafWidth, leafHeight, topic.id))
    y += groupHeight + rowGap
  })
  const rootHeight = size === 'small' ? 149 : 157
  add(rootId, '大语言模型综述', 'root', topicColor(rootId), 0, (Math.max(rootHeight, y - rowGap) - rootHeight) / 2,
    rootWidth, rootHeight)
  return { nodes: [nodes.pop()!, ...nodes], edges, positions }
}

// Move the actual coordinates during branch reveals so edges stay attached throughout the motion.
function useBranchMotion(layout: Layout) {
  const [positions, setPositions] = useState(layout.positions)
  const current = useRef(positions)
  useLayoutEffect(() => {
    const from = current.current
    const duration = motionDuration()
    const start = performance.now()
    let frame = 0
    function step(now: number) {
      const t = duration ? Math.min(Math.max((now - start) / duration, 0), 1) : 1
      const eased = 1 - (1 - t) ** 3
      const next = t === 1 ? layout.positions : new Map<string, XYPosition>()
      if (t < 1) for (const [id, end] of layout.positions) {
        const begin = from.get(id) ?? end
        next.set(id, { x: begin.x + (end.x - begin.x) * eased, y: begin.y + (end.y - begin.y) * eased })
      }
      current.current = next
      setPositions(next)
      if (t < 1) frame = requestAnimationFrame(step)
    }
    if (from !== layout.positions) step(start)
    return () => cancelAnimationFrame(frame)
  }, [layout])
  return positions
}

const SurveyCard = memo(function SurveyCard({ id, data }: NodeProps<SurveyNode>) {
  const expanded = data.level === 'leaf' ? !!data.active : data.expanded
  return <>
    {data.level !== 'root' && <Handle type="target" position={Position.Left} />}
    <button type="button" data-topic={id} className={`survey-node survey-${data.level}${data.active ? ' is-selected' : ''}`}
      style={{ '--topic-bg': data.color } as CSSProperties} aria-expanded={expanded} aria-controls="details"
      aria-label={data.level === 'root' ? data.label : undefined}>
      {data.level === 'root'
        ? <span aria-hidden="true" className="survey-root-label">{Array.from(data.label, (char,i) => <span key={i}>{char}</span>)}</span>
        : <span>{data.label}</span>}
      {data.level === 'primary' && <ChevronRight aria-hidden="true" className="survey-branch-chevron" size={14} />}
    </button>
    {data.level !== 'leaf' && <Handle type="source" position={Position.Right} />}
  </>
})
const nodeTypes = { survey: SurveyCard }

function CanvasControls({ fit, reset }: { fit: () => void; reset: () => void }) {
  const zoom = useViewportStore(s => s.transform[2])
  const { zoomIn, zoomOut } = useReactFlow()
  return <Panel position="bottom-left" className="survey-controls">
    <GraphViewTools zoom={zoom} minZoom={minZoom} maxZoom={maxZoom}
      onZoomOut={() => void zoomOut({duration:motionDuration()})}
      onZoomIn={() => void zoomIn({duration:motionDuration()})} onFit={fit} onReset={reset}/>
  </Panel>
}

function SurveyCanvas({ topicId, onSelectTopic }: Props) {
  const width = useViewportStore(s => s.width), height = useViewportStore(s => s.height)
  const { getViewport, setViewport, viewportInitialized } = useReactFlow<SurveyNode>()
  const [open, setOpen] = useState(() => new Set([rootId, topics[0].id]))
  const [offsets, setOffsets] = useState(readOffsets)
  const offsetsRef = useRef(offsets)
  const anchor = useRef<{ id: string; screenY: number } | null>(null)
  const size = width < 520 ? 'small' : width < 760 ? 'medium' : 'large'
  const layout = useMemo(() => layoutTree(open, size), [open, size])
  const positions = useBranchMotion(layout)
  const decorated = useMemo(() => layout.nodes.map(n => n.id === topicId
    ? { ...n, data: { ...n.data, active: true } } : n), [layout, topicId])
  const nodes = useMemo(() => decorated.map(n => {
    const p = positions.get(n.id) ?? n.position, d = offsets[n.id]
    return d ? { ...n, position: { x: p.x + d.x, y: p.y + d.y } } : p === n.position ? n : { ...n, position: p }
  }), [decorated, positions, offsets])

  // Returning from the reader can select a topic inside a closed branch.
  useEffect(() => {
    if (topicId === null) return
    const path = [rootId]
    if (topicById.get(topicId)?.children?.length) path.push(topicId)
    const parent = parentById.get(topicId)
    if (parent) path.push(parent)
    setOpen(previous => path.every(id => previous.has(id)) ? previous : new Set([...previous, ...path]))
  }, [topicId])

  const fit = useCallback((duration: number) => {
    const boxes = layout.nodes.map(n => {
      const d = offsetsRef.current[n.id]
      const x = n.position.x + (d?.x ?? 0), y = n.position.y + (d?.y ?? 0)
      return { x, y, right: x + n.width!, bottom: y + n.height! }
    })
    // Frame the destination geometry, including during a reveal or immediately after a reset.
    const x = Math.min(...boxes.map(n => n.x)), y = Math.min(...boxes.map(n => n.y))
    const bounds = { x, y, width: Math.max(...boxes.map(n => n.right)) - x, height: Math.max(...boxes.map(n => n.bottom)) - y }
    const view = getViewportForBounds(bounds, width, height, minZoom, 1.15, padding)
    void setViewport(view, { duration })
  }, [layout, width, height, setViewport])

  const previousSize = useRef('')
  useEffect(() => {
    if (!viewportInitialized || !width || !height) return
    const signature = `${width}/${height}`
    const initial = previousSize.current === ''
    const resized = previousSize.current !== signature
    previousSize.current = signature
    if (initial && width >= 700) {
      fit(0)
      return
    }
    const pinned = anchor.current
    const id = pinned?.id ?? topicId
    const n = layout.nodes.find(item => item.id === id)
    if (!n) {
      if (resized) fit(0)
      return
    }
    anchor.current = null
    const view = getViewport(), delta = offsetsRef.current[n.id]
    const left = (n.position.x + (delta?.x ?? 0)) * view.zoom
    const top = (n.position.y + (delta?.y ?? 0)) * view.zoom
    const w = n.width! * view.zoom, h = n.height! * view.zoom
    // Keep the clicked row under the pointer while its children expand around it.
    const anchorY = pinned ? pinned.screenY - top - h / 2 : view.y
    const children = layout.nodes.filter(child => parentById.get(child.id) === n.id)
    const familyRight = Math.max(left + w, ...children.map(child =>
      (child.position.x + (offsetsRef.current[child.id]?.x ?? 0) + child.width!) * view.zoom))
    // A desktop reading panel narrows the canvas. Keep the newly opened column beside the selected topic.
    const right = familyRight - left <= width - 24 ? familyRight : left + w
    const x = Math.max(12 - left, Math.min(width - 12 - right, view.x))
    const y = Math.max(12 - top, Math.min(height - 52 - h - top, anchorY))
    if (view.x !== x || view.y !== y) void setViewport({ ...view, x, y }, { duration: resized ? 0 : motionDuration() })
  }, [topicId, layout, width, height, viewportInitialized, getViewport, setViewport, fit])

  const move: OnNodesChange<SurveyNode> = useCallback(changes => {
    let next: Offsets | undefined
    for (const change of changes) {
      if (change.type !== 'position' || !change.position) continue
      const base = positions.get(change.id)
      if (!base) continue
      next ??= { ...offsetsRef.current }
      next[change.id] = { x: change.position.x - base.x, y: change.position.y - base.y }
    }
    if (next) { offsetsRef.current = next; setOffsets(next) }
  }, [positions])

  function select(n: SurveyNode) {
    const id = n.id
    if (n.data.level === 'leaf') { onSelectTopic(topicId === id ? null : id); return }
    const view = getViewport()
    anchor.current = { id, screenY: view.y + (n.position.y + n.height! / 2) * view.zoom }
    const opening = !open.has(id)
    setOpen(previous => {
      const next = new Set(previous)
      if (opening) next.add(id)
      else next.delete(id)
      return next
    })
    if (opening) onSelectTopic(id)
    else if (id === rootId || id === topicId || (topicId && parentById.get(topicId) === id)) onSelectTopic(null)
  }

  function reset() {
    offsetsRef.current = {}
    setOffsets({})
    saveOffsets({})
    fit(motionDuration())
  }

  return <ReactFlow<SurveyNode> className={`survey-canvas survey-size-${size}`} aria-label="综述主题树" nodes={nodes} edges={layout.edges} nodeTypes={nodeTypes}
    minZoom={minZoom} maxZoom={maxZoom} onNodesChange={move} onNodeClick={(_, n) => select(n)}
    onNodeDragStop={() => saveOffsets(offsetsRef.current)} nodeDragThreshold={nodeDragThreshold} nodesConnectable={false}
    nodesFocusable={false} edgesFocusable={false} elementsSelectable={false} deleteKeyCode={null} zoomOnDoubleClick={false}>
    <Background gap={18} size={1} color="#d8d8d8" />
    <CanvasControls fit={() => fit(motionDuration())} reset={reset} />
    <Panel position="bottom-right" className="survey-gesture-hint">拖动节点调整位置，拖动画布平移</Panel>
  </ReactFlow>
}

export function TopicGraph(props: Props) {
  return <ReactFlowProvider><SurveyCanvas {...props} /></ReactFlowProvider>
}
