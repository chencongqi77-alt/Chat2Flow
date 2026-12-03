import type {CSSProperties} from 'react'
import './survey-graph-theme.css'

// Keep branch identity when a reader navigates into a subtree or changes view.
// Longer legacy taxonomies receive a distinct hue even beyond the named palette.
export function graphTone(index?:number) {
  if (index===undefined || index<0) return {}
  return {'data-tone':index,style:{'--survey-hue':((index*137.508+51)%360)+'deg'} as CSSProperties}
}
