import { useEffect, useMemo } from 'react'
import { Graph, layout } from '@dagrejs/dagre'
import { Background, Handle, Position, ReactFlow, useReactFlow, useViewportStore, type FitViewOptions, type Edge, type Node, type NodeProps } from '@xyflow/react'

import {nodeDragThreshold, useDraggableNodes} from '../src/graphInteractions'

type SectionNode = Node<{ title: string; page: number }, 'section'>
const sections = [
  { title: 'Overview', page: 1 },
  { title: 'Methods', page: 2 },
  { title: 'Evidence', page: 3 },
]
const edges: Edge[] = [
  { id: 'overview-methods', source: '1', target: '2', type: 'smoothstep' },
  { id: 'overview-evidence', source: '1', target: '3', type: 'smoothstep' },
]

function layoutSections(): SectionNode[] {
  const width = 142, height = 70
  const graph = new Graph().setGraph({ rankdir: 'TB', nodesep: 20, ranksep: 58 })
  graph.setDefaultEdgeLabel(() => ({}))
  for (const section of sections) graph.setNode(String(section.page), { width, height })
  for (const edge of edges) graph.setEdge(edge.source, edge.target)
  layout(graph, { constraints: [{ left: '2', right: '3' }] })
  return sections.map((section) => {
    const id = String(section.page)
    const { x, y } = graph.node(id)
    return { id, type: 'section', data: section, position: { x: x - width / 2, y: y - height / 2 },
      width, height, ariaLabel: `${section.title}，物理页 ${section.page}` }
  })
}
const nodes = layoutSections()
function Section({ data }: NodeProps<SectionNode>) {
  return <div className="section-card">
    <Handle type="target" position={Position.Top} />
    <small>P. {String(data.page).padStart(2, '0')}</small>
    <strong>{data.title}</strong>
    <Handle type="source" position={Position.Bottom} />
  </div>
}
const nodeTypes = { section: Section }
const fitOptions: FitViewOptions<SectionNode> = { padding: '22px', maxZoom: 1.35 }

function FitGraphToPanel() {
  const width = useViewportStore((state) => state.width)
  const height = useViewportStore((state) => state.height)
  const { fitView } = useReactFlow<SectionNode>()
  useEffect(() => {
    if (width && height) void fitView(fitOptions)
  }, [fitView, width, height])
  return null
}

export function SectionGraph({ page, onSelect }: { page: number | null; onSelect: (page: number) => void }) {
  const layout = useMemo(() => nodes.map(node => ({ ...node, className: node.data.page === page ? 'current' : '' })), [page])
  const {nodes:graphNodes,onNodesChange} = useDraggableNodes<SectionNode>(layout)
  return <ReactFlow<SectionNode> nodes={graphNodes} edges={edges} nodeTypes={nodeTypes}
    onNodeClick={(_, node) => onSelect(node.data.page)}
    fitView fitViewOptions={fitOptions}
    onNodesChange={onNodesChange} nodeDragThreshold={nodeDragThreshold} nodesConnectable={false} deleteKeyCode={null}
    zoomOnScroll={false} panOnScroll={false} zoomOnDoubleClick={false}>
    <FitGraphToPanel />
    <Background color="#d2d2d2" gap={16} size={1} />
  </ReactFlow>
}
