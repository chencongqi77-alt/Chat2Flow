import {Maximize, Minus, Plus, RotateCcw} from 'lucide-react'
import './graph-view-tools.css'

type Props = {
  zoom:number
  minZoom:number
  maxZoom:number
  onZoomIn:()=>void
  onZoomOut:()=>void
  onFit:()=>void
  onReset:()=>void
}

export default function GraphViewTools({zoom,minZoom,maxZoom,onZoomIn,onZoomOut,onFit,onReset}:Props) {
  return <div className="graph-view-tools" role="group" aria-label="图谱视图控制">
    <button type="button" aria-label="缩小" title="缩小" disabled={zoom <= minZoom} onClick={onZoomOut}><Minus size={15}/></button>
    <output aria-label="缩放比例">{Math.round(zoom * 100)}%</output>
    <button type="button" aria-label="放大" title="放大" disabled={zoom >= maxZoom} onClick={onZoomIn}><Plus size={15}/></button>
    <button type="button" aria-label="适应视图" title="适应视图" onClick={onFit}><Maximize size={15}/></button>
    <button type="button" aria-label="重置节点位置" title="重置节点位置" onClick={onReset}><RotateCcw size={15}/></button>
  </div>
}
