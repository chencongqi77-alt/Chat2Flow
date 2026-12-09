import { useCallback, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore, type AnchorHTMLAttributes, type FormEvent, type MouseEventHandler, type ReactNode } from 'react'
import { ArrowLeft, CircleUserRound, ChevronDown, ChevronRight, Compass, List, PanelLeftClose, PanelLeftOpen, Search } from 'lucide-react'
import { PRODUCT_NAME } from '../brand'
import { colorOf, navigate, topicUrl, urlFor, type Topic } from './data'

export function Link({href = '/', onClick, onNavigate, ...rest}: AnchorHTMLAttributes<HTMLAnchorElement> & {onNavigate?: MouseEventHandler<HTMLAnchorElement>}) {
  return <a {...rest} href={href} onClick={event => {
    onClick?.(event)
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || rest.target || !href.startsWith('/')) return
    const target = new URL(href, location.origin)
    if (target.pathname === '/' && !target.searchParams.has('view') && !target.searchParams.has('topic')) {
      onNavigate?.(event)
      if (event.defaultPrevented) return
      event.preventDefault()
      navigate(href)
    }
  }} />
}
function Header({query = '', trailing, showSearch}: {query?: string; trailing?: ReactNode; showSearch: boolean}) {
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const input = new FormData(event.currentTarget).get('q')
    if (typeof input === 'string' && input.trim()) navigate(urlFor('/', {q: input.trim()}))
  }
  return <header className={'ex-header' + (showSearch ? '' : ' ex-header-compact')}>
    <Link href="/" className="ex-brand" aria-label={PRODUCT_NAME + ' 首页'}>{PRODUCT_NAME}</Link>
    {showSearch && <form key={query} action="/" role="search" className="ex-global-search" onSubmit={search}>
      <input aria-label="全局搜索" name="q" type="search" placeholder="搜索主题、论文或关键词" defaultValue={query} maxLength={256} required/>
      <button type="submit" aria-label="搜索全馆"><Search size={17}/></button>
    </form>}
    {trailing ?? <Link href="/?account=1" className="ex-read-link"><CircleUserRound size={16}/><span>个人中心</span></Link>}
  </header>
}
export type Crumb = {label: string; href?: string}
type BreadcrumbProps = {items: Crumb[]; back?: string; directory?: () => void; directoryOpen?: boolean; directoryLabel?: string}
function Breadcrumbs({items, back, directory, directoryOpen, directoryLabel = '全局目录'}: BreadcrumbProps) {
  if (!items.length && !back && !directory) return null
  return <div className="ex-context">
    {items.length > 0 && <nav className="ex-breadcrumb" aria-label="面包屑"><ol>{items.map((item, index) =>
      <li key={index}>{index > 0 && <ChevronRight size={13}/>}
        {item.href ? <Link href={item.href} title={item.label}>{item.label}</Link> : <span aria-current="page" title={item.label}>{item.label}</span>}
      </li>)}</ol></nav>}
    {back && <Link className="ex-back" href={back} aria-label="返回上一级"><ArrowLeft size={14}/><span>返回上一级</span></Link>}
    {directory && <button className="ex-dir-toggle" onClick={directory} aria-expanded={directoryOpen}
      aria-controls={directoryOpen ? 'ex-directory' : undefined}><PanelLeftOpen size={15}/>{directoryLabel}</button>}
  </div>
}
export function NavigationBar({query, trailing, showSearch = true, ...path}: BreadcrumbProps & {query?: string; trailing?: ReactNode; showSearch?: boolean}) {
  return <div className="ex-navigation-bar">
    <Header query={query} trailing={trailing} showSearch={showSearch}/>
    <Breadcrumbs {...path}/>
  </div>
}
const desktopDirectory = window.matchMedia('(min-width: 861px)')
function subscribeWidth(update: () => void) {
  desktopDirectory.addEventListener('change', update)
  return () => desktopDirectory.removeEventListener('change', update)
}
type DirectoryHighlight = {highlightedId?: string | null; onHighlight?: (id: string | null) => void}
function DirectoryBranch({topic, color, selected, onFollow, highlightedId, onHighlight, topicHref}:
  {topic: Topic; color: string; selected?: string; onFollow: () => void; topicHref: (id: string) => string} & DirectoryHighlight) {
  const isCurrent = topic.id === selected
  const canToggleHere = isCurrent && ['/', '/explore'].includes(location.pathname) && topic.children.length > 0
  const selectedInBranch = isCurrent || topic.children.some(child => child.id === selected) ? selected : undefined
  const [expanded, setExpanded] = useState(Boolean(selectedInBranch))
  useEffect(() => {
    setExpanded(Boolean(selectedInBranch))
  }, [selectedInBranch])
  const childrenId = 'directory-children-' + topic.id
  const toggleLabel = (expanded ? '收起' : '展开') + topic.nameZh + '的子主题'
  return <li>
    <div className="ex-directory-row">
      <Link className={'ex-directory-topic' + (highlightedId === topic.id ? ' is-highlighted' : '')} href={topicHref(topic.id)} aria-current={isCurrent ? 'page' : undefined}
        onMouseEnter={() => onHighlight?.(topic.id)} onMouseLeave={() => onHighlight?.(null)}
        onFocus={() => onHighlight?.(topic.id)} onBlur={() => onHighlight?.(null)}
        aria-expanded={canToggleHere ? expanded : undefined}
        aria-controls={canToggleHere ? childrenId : undefined}
        onNavigate={event => {
          if (canToggleHere) {
            event.preventDefault()
            setExpanded(value => !value)
          } else {
            onFollow()
          }
        }}>
        <i aria-hidden="true" style={{backgroundColor: color}}/>{topic.nameZh}
      </Link>
      {topic.children.length > 0 && <button type="button" className="ex-directory-toggle" aria-label={toggleLabel}
        title={toggleLabel} aria-expanded={expanded} aria-controls={childrenId} onClick={() => setExpanded(value => !value)}>
        <ChevronDown size={14}/>
      </button>}
    </div>
    {topic.children.length > 0 && <div className="ex-directory-disclosure" id={childrenId} inert={!expanded}>
      <div className="ex-directory-clip">
        <ul className="ex-directory-children">
          {topic.children.map(child => <li key={child.id}>
            <Link href={topicHref(child.id)} onNavigate={onFollow} aria-current={child.id === selected ? 'page' : undefined}>{child.nameZh}</Link>
          </li>)}
        </ul>
      </div>
    </div>}
  </li>
}
export type DirectoryProps = DirectoryHighlight & {
  roots: Topic[]
  selected?: string
  home?: boolean
  homeHref?: string
  homeLabel?: string
  directoryLabel?: string
  topicHref?: (id: string) => string
  expanded?: boolean
  onToggle: () => void
}
export function Directory({roots, selected, home, expanded = true, onToggle, highlightedId, onHighlight,
  homeHref = '/', homeLabel = '全局知识地图', directoryLabel = '全局目录', topicHref = topicUrl}: DirectoryProps) {
  const toggle = useRef<HTMLButtonElement>(null)
  const toggleLabel = (expanded ? '收起' : '展开') + directoryLabel
  const ToggleIcon = expanded ? PanelLeftClose : PanelLeftOpen
  function closeOnFollow() {
    if (!desktopDirectory.matches) onToggle()
  }
  const closeDrawer = useEffectEvent(closeOnFollow)
  useEffect(() => {
    if (desktopDirectory.matches) return
    const trigger = document.activeElement
    toggle.current?.focus({preventScroll:true})
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') closeDrawer()
    }
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('keydown', escape)
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({preventScroll:true})
    }
  }, [])
  return <aside id="ex-directory" className="ex-directory" data-collapsed={!expanded} aria-label={directoryLabel}>
    <div className="ex-directory-title">
      {expanded && <h2><List size={16}/>{directoryLabel}</h2>}
      <button ref={toggle} type="button" onClick={onToggle} title={toggleLabel} aria-label={toggleLabel}
        aria-expanded={expanded} aria-controls="ex-directory-tree"><ToggleIcon size={17}/></button>
    </div>
    <nav id="ex-directory-tree" hidden={!expanded}>
      <ul><li>
        <Link href={homeHref} className="ex-directory-home" onNavigate={closeOnFollow} aria-current={home ? 'page' : undefined}><Compass size={16}/>{homeLabel}</Link>
        <ul className="ex-directory-branches">
          {roots.map(root => <DirectoryBranch key={root.id} topic={root} color={colorOf(root, roots)} selected={selected} onFollow={closeOnFollow}
            highlightedId={highlightedId} onHighlight={onHighlight} topicHref={topicHref}/>)}
        </ul>
      </li></ul>
    </nav>
    {!expanded && <nav className="ex-directory-rail" aria-label="主题快捷导航">
      <Link href={homeHref} title={homeLabel} aria-label={homeLabel} aria-current={home ? 'page' : undefined}><Compass size={17}/></Link>
      {roots.map(root => <Link key={root.id} href={topicHref(root.id)} title={root.nameZh} aria-label={root.nameZh}
        aria-current={root.id === selected ? 'page' : root.children.some(child => child.id === selected) ? 'location' : undefined}
        className={highlightedId === root.id ? 'is-highlighted' : undefined}
        onMouseEnter={() => onHighlight?.(root.id)} onMouseLeave={() => onHighlight?.(null)}
        onFocus={() => onHighlight?.(root.id)} onBlur={() => onHighlight?.(null)}>
        <i aria-hidden="true" style={{backgroundColor:colorOf(root, roots)}}/>
      </Link>)}
    </nav>}
  </aside>
}
function useStoredPanel(key: string) {
  const [open, setOpen] = useState(() => {
    try { return sessionStorage.getItem(key) !== 'closed' }
    catch { return true }
  })
  const updateOpen = useCallback((value: boolean) => {
    setOpen(value)
    try { sessionStorage.setItem(key, value ? 'open' : 'closed') } catch { /* Storage is optional. */ }
  }, [key])
  return [open, updateOpen] as const
}
export function useExplorePanels() {
  const desktop = useSyncExternalStore(subscribeWidth, () => desktopDirectory.matches)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [directoryOpen, setDirectoryOpen] = useStoredPanel('kesearch.directory.v1')
  const [sideOpen, setSideOpen] = useStoredPanel('kesearch.explore.side-pane.v1')
  return {
    desktop,
    directoryOpen: desktop ? directoryOpen : drawerOpen,
    setDirectoryOpen: desktop ? setDirectoryOpen : setDrawerOpen,
    sideOpen: !desktop || sideOpen,
    setSideOpen,
    onToggleSide: () => setSideOpen(!sideOpen),
  }
}
export function LoadState({error, retry, label = '正在读取馆藏…', errorLabel = '无法读取馆藏数据。'}:
  {error?: string; retry: () => void; label?: string; errorLabel?: string}) {
  return <div className="ex-state" role={error ? 'alert' : 'status'}>
    <span>{error ? errorLabel + error : label}</span>
    {error && <button onClick={retry}>重新读取</button>}
  </div>
}
