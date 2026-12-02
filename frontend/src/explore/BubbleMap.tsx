import { memo, useEffectEvent, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { interpolateZoom } from 'd3-interpolate'
import { createBubbleForces, type BubbleBody } from './bubbleForces'
import { colorOf, topicUrl, type Topic } from './data'

type Props = {
  topics: Topic[]
  activeId: string | null
  focusId: string | null
  onHighlight: (id: string | null) => void
  onActivate: (id: string) => void
  onFocusComplete: (id: string) => void
  topicHref?: (id: string) => string
  topicLabel?: (topic: Topic) => string
  label?: string
}
const mapHeight = 600
const segmenter = new Intl.Segmenter('zh', {granularity: 'word'})

const BubbleLabel = memo(function BubbleLabel({topic, radius, name}: {topic: Topic; radius: number; name: string}) {
  const preferredSize = Math.min(22, Math.max(15, radius * .28))
  const step = 1.18
  const candidates = [[name]]
  for (const {index, segment} of segmenter.segment(name)) {
    if (index && !/^[、，]/.test(segment)) candidates.push([name.slice(0, index), name.slice(index)])
  }
  // Size each possible word break against the circle at that line's height.
  // Prefer a single line when the whole title already fits at reading size.
  const choices = candidates.map(lines => {
    const reach = lines.map((line, i) => Math.hypot(line.length / 2, Math.abs((i - lines.length / 2) * step) + .63))
    reach.push(Math.hypot(String(topic.paperCount).length * .26, lines.length * step / 2 + .53))
    const balance = lines.length === 2 ? Math.abs(lines[0].length - lines[1].length) : 0
    return {lines, balance, size: Math.min(preferredSize, radius * .94 / Math.max(...reach))}
  })
  const {lines, size} = choices[0].size >= preferredSize * .94 ? choices[0]
    : choices.sort((a, b) => b.size - a.size || a.balance - b.balance)[0]
  const top = -(lines.length * step) / 2
  return <text textAnchor="middle" dominantBaseline="central" fill="currentColor" fontSize={size} aria-hidden="true">
    {lines.map((part, i) => <tspan key={i} x="0" y={(top + i * step) * size}>{part}</tspan>)}
    <tspan className="ex-bubble-count" x="0" y={(top + lines.length * step) * size} fontSize={size * .86}>{topic.paperCount}</tspan>
  </text>
})

type Drag = {
  pointerId: number
  anchor: SVGAElement
  topicId: string
  startX: number
  startY: number
  offsetX: number
  offsetY: number
  moved: boolean
}

function pointInMap(svg: SVGSVGElement, x: number, y: number) {
  const matrix = svg.getScreenCTM()
  return matrix && new DOMPoint(x, y).matrixTransform(matrix.inverse())
}

export default function BubbleMap({topics, activeId, focusId, onHighlight, onActivate, onFocusComplete,
  topicHref = topicUrl, topicLabel, label = '大语言模型综述气泡图'}: Props) {
  const svg = useRef<SVGSVGElement>(null)
  const camera = useRef<SVGGElement>(null)
  const forces = useRef<ReturnType<typeof createBubbleForces> | null>(null)
  const drag = useRef<Drag | null>(null)
  const draggedLink = useRef<string | null>(null)
  const [radii, setRadii] = useState<Map<string, number>>(() => new Map())
  const complete = useEffectEvent(onFocusComplete)

  useLayoutEffect(() => {
    const chart = svg.current!
    const links = new Map(Array.from(chart.querySelectorAll<SVGAElement>('a[data-topic]'), anchor =>
      [anchor.dataset.topic!, {anchor, circle: anchor.querySelector('circle')!}] as const))
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    function measure() {
      const frame = chart.parentElement!.getBoundingClientRect()
      const width = mapHeight * chart.clientWidth / Math.max(1, chart.clientHeight)
      const center = (document.documentElement.clientWidth / 2 - frame.left) * width / Math.max(1, frame.width)
      return {width, center}
    }
    let view = measure()
    chart.setAttribute('viewBox', `0 0 ${view.width} ${mapHeight}`)
    function paint(nodes: readonly BubbleBody[], pointerNearby = false) {
      for (const node of nodes) {
        const el = links.get(node.id)!
        el.anchor.setAttribute('transform', `translate(${node.x},${node.y})`)
        el.circle.setAttribute('r', String(node.r))
        // Compress the moving disk along its travel, keeping labels level and the collision rim intact.
        if (pointerNearby && Math.max(Math.abs(node.vx), Math.abs(node.vy)) > .4) {
          const scaleX = 1 - Math.min(.06, Math.abs(node.vx) / node.baseR)
          const scaleY = 1 - Math.min(.06, Math.abs(node.vy) / node.baseR)
          el.circle.setAttribute('transform', `scale(${scaleX},${scaleY})`)
        } else if (el.circle.hasAttribute('transform')) {
          el.circle.removeAttribute('transform')
        }
      }
    }
    const simulation = createBubbleForces(topics, view.width, mapHeight, paint, motion.matches, view.center)
    forces.current = simulation
    paint(simulation.nodes)
    const updateLabels = () => setRadii(new Map(simulation.nodes.map(node => [node.id, node.baseR])))
    updateLabels()
    const resize = new ResizeObserver(() => {
      const next = measure()
      if (!next.width || (Math.abs(next.width - view.width) < .1 && Math.abs(next.center - view.center) < .1)) return
      view = next
      chart.setAttribute('viewBox', `0 0 ${view.width} ${mapHeight}`)
      simulation.resize(view.width, mapHeight, view.center)
      updateLabels()
    })
    resize.observe(chart)
    let visible = true
    const updateVisibility = () => simulation.setActive(visible && !document.hidden)
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      updateVisibility()
    })
    intersection.observe(chart)
    const updateMotion = () => simulation.setReducedMotion(motion.matches)
    motion.addEventListener('change', updateMotion)
    document.addEventListener('visibilitychange', updateVisibility)
    return () => {
      resize.disconnect()
      intersection.disconnect()
      motion.removeEventListener('change', updateMotion)
      document.removeEventListener('visibilitychange', updateVisibility)
      simulation.dispose()
      forces.current = null
      drag.current = null
    }
  }, [topics])

  useLayoutEffect(() => {
    forces.current?.hover(activeId)
  }, [activeId, topics])

  useLayoutEffect(() => {
    if (!focusId) return
    forces.current?.setPointer(null)
    const chart = svg.current!
    const layer = camera.current!
    const node = forces.current?.nodes.find(b => b.id === focusId)
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    if (!node || motion.matches || document.hidden) {
      complete(focusId)
      return
    }
    // In the enlarged, scrollable map the visible center can differ from the SVG center.
    const box = chart.getBoundingClientRect()
    const panel = chart.parentElement!.getBoundingClientRect()
    const center = pointInMap(chart,
      (Math.max(panel.left, box.left) + Math.min(panel.right, box.right)) / 2,
      (Math.max(panel.top, box.top) + Math.min(panel.bottom, box.bottom)) / 2)!
    const span = chart.viewBox.baseVal.width
    const zoom = interpolateZoom([center.x, center.y, span], [node.x, node.y, span / 1.38])
    const start = performance.now()
    let frame = 0
    function advance(now: number) {
      const t = Math.min(1, (now - start) / 280)
      const [x, y, width] = zoom(t * t * (3 - 2 * t))
      layer.setAttribute('transform', `translate(${center.x},${center.y}) scale(${span / width}) translate(${-x},${-y})`)
      if (t < 1) frame = requestAnimationFrame(advance)
      else complete(focusId!)
    }
    frame = requestAnimationFrame(advance)
    const skip = () => {
      if (motion.matches || document.hidden) {
        cancelAnimationFrame(frame)
        complete(focusId)
      }
    }
    motion.addEventListener('change', skip)
    document.addEventListener('visibilitychange', skip)
    return () => {
      cancelAnimationFrame(frame)
      layer.removeAttribute('transform')
      motion.removeEventListener('change', skip)
      document.removeEventListener('visibilitychange', skip)
    }
  }, [focusId])

  function pointerDown(event: PointerEvent<Element>, topicId: string) {
    if (focusId || drag.current || !event.isPrimary || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    const node = forces.current?.nodes.find(b => b.id === topicId)
    const start = pointInMap(svg.current!, event.clientX, event.clientY)
    if (!start || !node) return
    forces.current?.setPointer(null)
    draggedLink.current = null
    const anchor = event.currentTarget
    if (!(anchor instanceof SVGAElement)) return
    anchor.setPointerCapture(event.pointerId)
    drag.current = {pointerId:event.pointerId, anchor, topicId, startX:event.clientX, startY:event.clientY,
      offsetX:node.x - start.x, offsetY:node.y - start.y, moved:false}
  }
  function pointerMove(event: PointerEvent<SVGSVGElement>) {
    const current = drag.current
    if (!current) {
      if (!focusId && event.pointerType === 'mouse' && event.buttons === 0) {
        forces.current?.setPointer(pointInMap(event.currentTarget, event.clientX, event.clientY))
      }
      return
    }
    if (event.pointerId !== current.pointerId) return
    if (!current.moved && Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < 5) return
    const point = pointInMap(event.currentTarget, event.clientX, event.clientY)
    if (!point) return
    current.moved = true
    current.anchor.dataset.dragging = 'true'
    forces.current?.drag(current.topicId, point.x + current.offsetX, point.y + current.offsetY)
  }
  function endPointer(event: PointerEvent<SVGSVGElement>) {
    const current = drag.current
    if (!current || event.pointerId !== current.pointerId) return
    drag.current = null
    if (current.moved) {
      draggedLink.current = current.topicId
      forces.current?.release()
      delete current.anchor.dataset.dragging
      onHighlight(null)
    }
    if (current.anchor.hasPointerCapture(event.pointerId)) current.anchor.releasePointerCapture(event.pointerId)
  }
  return <svg ref={svg} role="group" aria-label={label} className={focusId ? 'is-focusing' : undefined}
    onDragStart={event => event.preventDefault()} onPointerMove={pointerMove} onPointerUp={endPointer}
    onPointerLeave={() => forces.current?.setPointer(null)} onPointerCancel={endPointer} onLostPointerCapture={endPointer}>
    <g ref={camera}>{topics.filter(t => t.paperCount > 0).map(topic => <a key={topic.id} data-topic={topic.id}
      href={topicHref(topic.id)} aria-label={topic.nameZh + '，' + topic.paperCount + ' 篇综述'}
      className={'ex-bubble' + (activeId === topic.id ? ' is-active' : '') + (focusId === topic.id ? ' is-focused' : '')}
      onPointerEnter={() => { if (!drag.current) onHighlight(topic.id) }} onPointerLeave={() => { if (!drag.current) onHighlight(null) }}
      onFocus={event => { if (event.currentTarget.matches(':focus-visible')) onHighlight(topic.id) }} onBlur={() => onHighlight(null)}
      onPointerDown={event => pointerDown(event, topic.id)} onClick={event => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        if (event.detail > 0 && draggedLink.current === topic.id) { draggedLink.current = null; return }
        onActivate(topic.id)
      }}>
      <title>{topic.nameZh} · {topic.children.length} 个子主题 · {topic.paperCount} 篇综述</title>
      <circle fill={colorOf(topic, topics)}/>
      {radii.has(topic.id) && <BubbleLabel topic={topic} radius={radii.get(topic.id)!} name={topicLabel?.(topic) ?? topic.nameZh}/>}
    </a>)}</g>
  </svg>
}
