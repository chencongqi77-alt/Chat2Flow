import {Component, lazy, Suspense, useEffect, useSyncExternalStore, type ReactNode} from 'react'
import {navigate, subscribeLocation, useLocation} from './explore/data'

const Explore = lazy(() => import('./explore/Explore'))
const Reader = lazy(() => import('./reading/ReaderPage'))
const Atlas = lazy(async () => {
  await (await import('./atlas/catalog')).loadAtlasCatalog()
  return import('./atlas/Atlas')
})
const appPath = /^(?:\/|\/explore|\/account|\/reader(?:\.html|\/[^/]+)?|\/workbenches\/[^/]+)\/?$/

class RouteBoundary extends Component<{children:ReactNode},{failed:boolean}> {
  state = {failed:false}
  static getDerivedStateFromError() { return {failed:true} }
  render() {
    if (this.state.failed) return <main role="alert">平台暂时无法打开。<button onClick={()=>location.reload()}>重新加载</button></main>
    return this.props.children
  }
}

export default function Application() {
  const url = new URL(useLocation())
  const treeHome=useSyncExternalStore(subscribeLocation,()=>Boolean(history.state?.atlas))
  useEffect(() => {
    function follow(event:MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return
      const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null
      if (!anchor || anchor.target || anchor.hasAttribute('download') || anchor.getAttribute('href')?.startsWith('#')) return
      const next = new URL(anchor.href)
      if (next.origin !== location.origin || !appPath.test(next.pathname)) return
      event.preventDefault()
      navigate(next.href)
    }
    document.addEventListener('click',follow)
    return () => document.removeEventListener('click',follow)
  },[])
  const reader = url.pathname.startsWith('/reader') || url.pathname === '/' && (url.searchParams.has('job') || url.searchParams.has('surveyId'))
  const tree = url.pathname==='/' && (url.searchParams.get('view')==='tree' || url.searchParams.has('topic') && !url.searchParams.has('topicId') || !url.search && treeHome)
  return <RouteBoundary><Suspense fallback={<p role="status">正在打开工作台…</p>}>
    {reader ? <Reader/> : tree ? <Atlas/> : <Explore/>}
  </Suspense></RouteBoundary>
}
