import {useLayoutEffect, useRef, useState, type MouseEventHandler, type PointerEvent as ReactPointerEvent, type RefObject} from 'react'
import {select} from 'd3-selection'
import 'd3-transition'
import {zoom, zoomIdentity, zoomTransform, type D3ZoomEvent} from 'd3-zoom'
import GraphViewTools from '../GraphViewTools'
import {nodeDragThreshold, useNodeOffsets} from '../graphInteractions'

const normalMin = .25
const maxZoom = 2.25
const nodeSelector = '[data-graph-node]'
type Point = {x:number; y:number}
type Gesture = {node:HTMLElement; key:string; pointerId:number; start:Point; origin:Point; moved:boolean}
export type RoadmapViewport = {panBy:(dx:number,dy:number)=>void; scaleBy:(factor:number)=>void; fit:()=>void; reset:()=>void}

export function useRoadmapNodes() {
  const {offsets,move,resetPositions} = useNodeOffsets()
  const active = useRef<Gesture|null>(null)
  const suppressClick = useRef(false)

  function endDrag() {
    const drag = active.current
    if (!drag) return
    active.current = null
    suppressClick.current = drag.moved
    drag.node.removeAttribute('data-dragging')
    if (drag.node.hasPointerCapture(drag.pointerId)) drag.node.releasePointerCapture(drag.pointerId)
  }
  function onPointerDown(event:ReactPointerEvent<HTMLElement>) {
    if (!event.isPrimary) {endDrag(); return}
    suppressClick.current = false
    if (event.button || event.ctrlKey || !(event.target instanceof Element)) return
    const node = event.target.closest<HTMLElement>(nodeSelector)
    if (!node) return
    const key = node.dataset.graphNode!
    active.current = {node,key,pointerId:event.pointerId,start:{x:event.clientX,y:event.clientY},
      origin:offsets.get(key) ?? {x:0,y:0},moved:false}
    node.setPointerCapture(event.pointerId)
  }
  function onPointerMove(event:ReactPointerEvent<HTMLElement>) {
    const drag = active.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.start.x, dy = event.clientY - drag.start.y
    if (!drag.moved && Math.hypot(dx,dy) <= nodeDragThreshold) return
    drag.moved = true
    const k = zoomTransform(event.currentTarget).k
    drag.node.setAttribute('data-dragging','')
    move(new Map([[drag.key,{x:drag.origin.x+dx/k, y:drag.origin.y+dy/k}]]))
  }
  function onPointerUp(event:ReactPointerEvent<HTMLElement>) {
    if (active.current?.pointerId === event.pointerId) endDrag()
  }
  const onClickCapture:MouseEventHandler<HTMLElement> = event => {
    if (!suppressClick.current || !event.detail) return
    suppressClick.current = false
    event.preventDefault()
    event.stopPropagation()
  }
  function nodeProps(key:string) {
    const point = offsets.get(key)
    return {'data-graph-node':key,style:point ? {translate:point.x+'px '+point.y+'px'} : undefined}
  }
  return {nodeProps, offsets, resetPositions, events:{onPointerDown,onPointerMove,onPointerUp,
    onPointerCancel:onPointerUp,onLostPointerCapture:onPointerUp,onClickCapture}}
}

export function RoadmapTools({hostRef,camera,resetPositions}:{
  resetPositions:()=>void
  hostRef:RefObject<HTMLElement|null>
  camera:RefObject<RoadmapViewport|null>
}) {
  const [scale,setScale] = useState(1)
  const [minZoom,setMinZoom] = useState(normalMin)
  useLayoutEffect(() => {
    const host = hostRef.current
    const canvas = host?.querySelector<HTMLElement>('.roadmap-canvas')
    if (!host || !canvas) return
    const viewport = select(host)
    const behavior = zoom<HTMLElement,unknown>()
      .scaleExtent([normalMin,maxZoom]).touchable(() => true).clickDistance(nodeDragThreshold)
      .filter(event => !event.button && (!event.ctrlKey || event.type === 'wheel') &&
        (event.type !== 'wheel' || event.ctrlKey || !event.target.closest('[data-paper-group]')) &&
        (event.type !== 'mousedown' || !event.target.closest(nodeSelector)) &&
        (event.type !== 'touchstart' || event.touches.length > 1 || !event.target.closest(nodeSelector)))
      .on('zoom', ({transform}:D3ZoomEvent<HTMLElement,unknown>) => {
        const {x,y,k} = transform
        canvas.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + k + ')'
        host.style.setProperty('--road-dot-radius', .8*k + 'px')
        host.style.backgroundSize = 18*k + 'px ' + 18*k + 'px'
        host.style.backgroundPosition = x + 'px ' + y + 'px'
        setScale(k)
      })
    viewport.call(behavior).on('dblclick.zoom',null)
    function panBy(dx:number,dy:number) {
      if (!dx && !dy) return
      const k = zoomTransform(host!).k
      viewport.interrupt().call(behavior.translateBy,dx/k,dy/k)
    }
    function scrollPapers(event:WheelEvent) {
      if (event.ctrlKey || !(event.target instanceof Element) || !event.target.closest('[data-paper-group]')) return
      const unit = event.deltaMode===1 ? 16 : event.deltaMode===2 ? host!.clientHeight : 1
      panBy(-event.deltaX*unit,-event.deltaY*unit)
      event.preventDefault()
    }
    // Keep wheel and pinch tied to the pointer; ease only jumps initiated by the toolbar.
    const animate = () => !matchMedia('(prefers-reduced-motion: reduce)').matches
    const api:RoadmapViewport = {
      panBy,
      scaleBy(factor) {
        viewport.interrupt()
        if (animate()) viewport.transition().duration(170).call(behavior.scaleBy,factor)
        else viewport.call(behavior.scaleBy,factor)
      },
      fit() {
        const boxes = Array.from(canvas.querySelectorAll(nodeSelector), node => node.getBoundingClientRect())
        if (!boxes.length || !host.clientWidth || !host.clientHeight) return
        const rect = host.getBoundingClientRect()
        const view = zoomTransform(host)
        const left = view.invertX(Math.min(...boxes.map(b=>b.left)) - rect.left)
        const right = view.invertX(Math.max(...boxes.map(b=>b.right)) - rect.left)
        const top = view.invertY(Math.min(...boxes.map(b=>b.top)) - rect.top)
        const bottom = view.invertY(Math.max(...boxes.map(b=>b.bottom)) - rect.top)
        const usableHeight = Math.max(1,host.clientHeight - 76)
        const k = Math.min(1.1,Math.max(1,host.clientWidth-32) / Math.max(1,right-left),usableHeight / Math.max(1,bottom-top))
        const minimum = Math.min(k,normalMin)
        behavior.scaleExtent([minimum,maxZoom])
        setMinZoom(minimum)
        const target = zoomIdentity.translate((host.clientWidth-(right+left)*k)/2,16+(usableHeight-(bottom+top)*k)/2).scale(k)
        viewport.interrupt()
        if (animate()) viewport.transition().duration(170).call(behavior.transform,target)
        else viewport.call(behavior.transform,target)
      },
      reset() {
        resetPositions()
        behavior.scaleExtent([normalMin,maxZoom])
        setMinZoom(normalMin)
        viewport.interrupt().call(behavior.transform,zoomIdentity)
        const title = canvas.querySelector<HTMLElement>('.roadmap-title')
        const taxonomy = canvas.querySelector<HTMLElement>('.roadmap-taxonomy')
        if (title && taxonomy && host.clientWidth && host.clientHeight) {
          // Centre a compact map, and keep its title in reach when a survey has many branches.
          const left = Math.max(0,(host.clientWidth-canvas.offsetWidth)/2)
          const top = Math.min(Math.max(0,(host.clientHeight-canvas.offsetHeight)/2),
            host.clientHeight/2-taxonomy.offsetTop-title.offsetTop-title.offsetHeight/2)
          panBy(left,top)
        }
      },
    }
    camera.current = api
    function keyboard(event:KeyboardEvent) {
      if (event.target !== host || event.ctrlKey || event.metaKey || event.altKey) return
      switch (event.key) {
        case 'ArrowLeft': panBy(60,0); break
        case 'ArrowRight': panBy(-60,0); break
        case 'ArrowUp': panBy(0,60); break
        case 'ArrowDown': panBy(0,-60); break
        case '+': case '=': api.scaleBy(1.2); break
        case '-': api.scaleBy(1/1.2); break
        case '0': api.reset(); break
        default: return
      }
      event.preventDefault()
    }
    function revealFocus(event:FocusEvent) {
      if (!(event.target instanceof HTMLElement) || event.target === host || !event.target.matches(':focus-visible')) return
      const b = event.target.getBoundingClientRect(), frame = host!.getBoundingClientRect()
      const dx = b.left < frame.left+8 ? frame.left+8-b.left : Math.min(0,frame.right-8-b.right)
      const dy = b.top < frame.top+8 ? frame.top+8-b.top : Math.min(0,frame.bottom-56-b.bottom)
      panBy(dx,dy)
    }
    api.reset()
    host.addEventListener('wheel',scrollPapers,{passive:false})
    host.addEventListener('keydown',keyboard)
    host.addEventListener('focusin',revealFocus)
    return () => {
      host.removeEventListener('wheel',scrollPapers)
      host.removeEventListener('keydown',keyboard)
      host.removeEventListener('focusin',revealFocus)
      viewport.interrupt().on('.zoom',null)
      camera.current = null
    }
  },[hostRef,camera,resetPositions])
  return <div className="roadmap-camera-tools"><GraphViewTools zoom={scale} minZoom={minZoom} maxZoom={maxZoom}
    onZoomIn={() => camera.current?.scaleBy(1.2)} onZoomOut={() => camera.current?.scaleBy(1/1.2)}
    onFit={() => camera.current?.fit()} onReset={() => camera.current?.reset()}/></div>
}
