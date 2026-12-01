import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { PanelRightClose, PanelRightOpen, type LucideIcon } from 'lucide-react'
import './side-panel.css'

export type SidePanelControls = { sideOpen: boolean; onToggleSide: () => void }

type SidePanelProps = SidePanelControls & {
  className: string
  title: string
  label?: string
  icon: LucideIcon
  count?: string
  railAction?: ReactNode
  children: ReactNode
}

export default function SidePanel({className, title, label = title, icon: Icon, count, railAction, children,
  sideOpen, onToggleSide}: SidePanelProps) {
  const panel = useRef<HTMLElement>(null)
  const savedScroll = useRef<{href: string; top: number} | null>(null)
  const action = sideOpen ? '收起右栏' : '展开右栏'
  const ToggleIcon = sideOpen ? PanelRightClose : PanelRightOpen

  function toggle() {
    if (panel.current && sideOpen) savedScroll.current = {href: location.href, top: panel.current.scrollTop}
    onToggleSide()
  }
  useLayoutEffect(() => {
    if (sideOpen && panel.current && savedScroll.current?.href === location.href) {
      panel.current.scrollTop = savedScroll.current.top
    }
  }, [sideOpen])

  return <aside id="ex-side-pane" ref={panel} className={'ex-side-pane ' + className} aria-label={label}
    data-collapsed={!sideOpen} tabIndex={sideOpen ? 0 : undefined}>
    <header className="ex-side-heading">
      <h2><Icon size={17} aria-hidden="true"/>{title}</h2>
      {count && <span>{count}</span>}
      <button type="button" className="ex-side-toggle" title={action} aria-label={action}
        aria-controls="ex-side-content" aria-expanded={sideOpen} onClick={toggle}><ToggleIcon size={17}/></button>
    </header>
    <div id="ex-side-content">{children}</div>
    {railAction && <div className="ex-side-rail-action">{railAction}</div>}
  </aside>
}
