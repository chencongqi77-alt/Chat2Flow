import { useLayoutEffect, useRef } from 'react'
import { bindPaneSplitters } from '../paneSplitters'

export default function ExploreSplitters({directoryOpen, sideOpen}: {directoryOpen: boolean; sideOpen: boolean}) {
  const left = useRef<HTMLDivElement>(null)
  const right = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const layout = (left.current ?? right.current)?.parentElement
    if (!layout) return
    return bindPaneSplitters(layout, {
      left: {element:left.current, paneId:'ex-directory', label:'目录'},
      right: {element:right.current, paneId:'ex-side-pane', label:'右栏'},
    }, 'kesearch.explore.panel-widths.v1', widths => {
      if (widths) {
        layout.style.setProperty('--ex-left-width', widths.left + 'px')
        layout.style.setProperty('--ex-right-width', widths.right + 'px')
      } else {
        layout.style.removeProperty('--ex-left-width')
        layout.style.removeProperty('--ex-right-width')
      }
    })
  }, [directoryOpen, sideOpen])
  return <>
    {directoryOpen && <div className="pane-splitter" ref={left}/>}
    {sideOpen && <div className="pane-splitter" ref={right}/>}
  </>
}
