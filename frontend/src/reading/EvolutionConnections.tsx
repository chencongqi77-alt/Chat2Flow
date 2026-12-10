import {useLayoutEffect, useRef, useState} from 'react'
import {graphTone} from './surveyGraphTone'
import type {SurveyMap} from './surveyMap'

type Connector = {from:string; to:string; kind:'peer'|'path'|'child'; tone?:number; d:string}

// Round the corners of a shared stem in the gutter. This keeps the route clear
// of label boxes when a sibling group wraps across several physical rows.
function roundedFork(points:number[][]) {
  const stops=points.filter(([x,y],i)=>i===0 || x!==points[i-1][0] || y!==points[i-1][1])
  let d='M '+stops[0].join(' ')
  for(let i=1;i<stops.length-1;i++) {
    const [x,y]=stops[i], [px,py]=stops[i-1], [nx,ny]=stops[i+1]
    const radius=Math.min(9,Math.hypot(x-px,y-py)/2,Math.hypot(nx-x,ny-y)/2)
    d+=' L '+(x-Math.sign(x-px)*radius)+' '+(y-Math.sign(y-py)*radius)+
      ' Q '+x+' '+y+' '+(x+Math.sign(nx-x)*radius)+' '+(y+Math.sign(ny-y)*radius)
  }
  return d+' L '+stops.at(-1)!.join(' ')
}

export default function EvolutionConnections({scope,map}:{scope?:string;map:SurveyMap}) {
  const svg=useRef<SVGSVGElement>(null)
  const [paths,setPaths]=useState<Connector[]>([])
  useLayoutEffect(()=>{
    const diagram=svg.current!.parentElement!
    const nodes=new Map(Array.from(diagram.querySelectorAll<HTMLElement>('[data-graph-node]'),
      card=>[card.dataset.graphNode!,card]))
    const measure=()=>{
      const bounds=diagram.getBoundingClientRect()
      if (!bounds.width) return
      const connections:Connector[]=[]
      for (const [to,card] of nodes) {
        const from=card.dataset.graphParent, parent=from && nodes.get(from)
        if (!from || !parent) continue
        const level=card.closest<HTMLElement>('.evo-level')!
        const slot=card.closest<HTMLElement>('.evo-slot')!
        const box=card.getBoundingClientRect(), origin=parent.getBoundingClientRect()
        const px=origin.left+origin.width/2-bounds.left,py=origin.bottom-bounds.top
        const tx=box.left+box.width/2-bounds.left,ty=box.top-bounds.top
        const mid=(py+level.getBoundingClientRect().top-bounds.top)/2
        const role=card.dataset.role
        const kind=role==='peer' ? 'peer' : role==='child' ? 'child' : 'path'
        const paired=getComputedStyle(level).getPropertyValue('--paired').trim()==='1'
        const flank=slot.parentElement?.classList.contains('evo-flank') ? slot.parentElement : undefined
        let d:string
        if ((paired && (kind==='peer' || kind==='child')) || (flank && flank.childElementCount>1)) {
          const left=tx<px, end=(left?box.right:box.left)-bounds.left
          const center=ty+box.height/2
          const flankBox=flank?.getBoundingClientRect()
          const gutter=paired || !flankBox ? px : (left ? flankBox.right+6 : flankBox.left-6)-bounds.left
          d=roundedFork([[px,py],[px,mid],[gutter,mid],[gutter,center],[end,center]])
        } else {
          d='M '+px+' '+py+' C '+px+' '+mid+' '+tx+' '+mid+' '+tx+' '+ty
        }
        const tone=card.dataset.tone
        connections.push({from,to,kind,d,tone:tone===undefined ? undefined : Number(tone)})
      }
      // Keep the selected lineage visible where several links share a stem.
      setPaths(connections.sort((a,b)=>Number(a.kind==='path')-Number(b.kind==='path')))
    }
    const observer=new ResizeObserver(measure)
    observer.observe(diagram)
    for (const card of nodes.values()) observer.observe(card)
    measure()
    return ()=>observer.disconnect()
  },[scope,map])
  return <svg className="evolution-lines" ref={svg} aria-hidden="true">{paths.map(edge=>
    <path key={edge.to} data-from={edge.from} data-to={edge.to} data-edge-kind={edge.kind}
      {...graphTone(edge.tone)} d={edge.d}/>)}</svg>
}
