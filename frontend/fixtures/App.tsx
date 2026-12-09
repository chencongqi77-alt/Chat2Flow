import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { SectionGraph } from './SectionGraph'
import { PRODUCT_NAME } from '../src/brand'
import { pdfTheme } from '../src/reading/pdfTheme'
import type { Viewer } from '@embedpdf/viewer-react'

const PDFViewer = lazy(async () => ({ default: (await import('@embedpdf/viewer-react')).PDFViewer }))
const viewerFeatures = { 'documents.open': false, 'documents.tabs': false }
type Service = { status: 'up' | 'down'; version?: string; database?: string }
type Status = { database: Service; kesearch: Service; pageindex: Service }
const services = [['database', 'MySQL'], ['kesearch', '文献处理'], ['pageindex', 'PageIndex']] as const

function ServiceStatus() {
  const [status, setStatus] = useState<Status | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    async function update() {
      try {
        const response = await fetch('/api/status', { signal: abort.signal })
        if (!response.ok) throw new Error(String(response.status))
        const data: Status = await response.json()
        setStatus(data)
      } catch {
        if (!abort.signal.aborted) setFailed(true)
      }
    }
    void update()
    return () => abort.abort()
  }, [])
  return <div className="services" aria-label="服务连接">
    {failed ? <span role="alert">后端连接失败，请检查 Spring Boot 服务。</span> :
      services.map(([key, name]) => {
        const state = status?.[key].status
        return <span key={key} className="service" data-service={key} data-state={state || 'pending'}>
          <i aria-hidden="true" />{name}<small>{!state ? '检测中' : state === 'up' ? '已连接' : key === 'pageindex' ? '未连接 · 可选' : '未连接'}</small>
        </span>
      })}
  </div>
}

export default function App() {
  const [viewer, setViewer] = useState<Viewer | null>(null)
  const [physicalPage, setPhysicalPage] = useState<number | null>(null)
  const [count, setCount] = useState(0)
  const [failed, setFailed] = useState(false)
  const pendingPage = useRef<number | null>(null)
  useEffect(() => {
    if (!viewer) return
    let unsubscribePage: (() => void) | undefined
    const open = (id: string, pageCount: number) => {
      unsubscribePage?.()
      const stage = viewer.forDocument(id).get('stage')
      setCount(pageCount)
      setPhysicalPage(stage.getCurrentPageIndex() + 1)
      unsubscribePage = stage.onPageChanged(({ pageIndex }) => setPhysicalPage(pageIndex + 1))
      if (pendingPage.current !== null && pendingPage.current <= pageCount) {
        stage.goToPage(pendingPage.current - 1, { behavior: 'instant' })
        pendingPage.current = null
      }
    }
    const offOpen = viewer.documents.onOpened(({ documentId, info }) => open(documentId, info.pageCount))
    const offFailure = viewer.documents.onOpenFailed(() => setFailed(true))
    const doc = viewer.documents.getActive()
    if (doc?.status === 'ready') open(doc.id, doc.pageCount)
    if (doc?.status === 'error') setFailed(true)
    return () => { offOpen(); offFailure(); unsubscribePage?.() }
  }, [viewer])

  function goToPage(page: number) {
    const doc = viewer?.documents.getActive()
    if (viewer && doc?.status === 'ready') {
      if (page <= doc.pageCount) viewer.forDocument(doc.id).get('stage').goToPage(page - 1, { behavior: 'instant' })
    } else {
      pendingPage.current = page
    }
  }

  return <div className="app">
    <header className="mast"><a className="brand" href="/" aria-label={PRODUCT_NAME + ' 首页'}>{PRODUCT_NAME}</a><h1>文献阅读台</h1></header>
    <main>
      <div className="workspace">
        <section className="panel">
          <div className="panel-head"><h2>章节图</h2><span>3 个节点</span></div>
          <p className="graph-hint">点选章节，定位到 PDF 的对应物理页。</p>
          <div className="flow"><SectionGraph page={physicalPage} onSelect={goToPage} /></div>
        </section>
        <section className="panel document-panel">
          <div className="panel-head"><h2>样本文档</h2><output aria-label="当前物理页" aria-live="polite">
            {failed ? 'PDF 打开失败' : physicalPage === null ? '正在打开 PDF…' : `物理页 ${physicalPage} / ${count}`}
          </output></div>
          <div className="reader">
            <Suspense fallback={<p className="loading">加载阅读器…</p>}>
              <PDFViewer src="/api/sample.pdf" readOnly theme={pdfTheme} features={viewerFeatures}
                onReady={setViewer} style={{ display: 'block', height: '100%' }} />
            </Suspense>
          </div>
        </section>
        <aside className="panel status-panel">
          <div className="panel-head"><h2>服务连接</h2></div>
          <ServiceStatus />
        </aside>
      </div>
    </main>
  </div>
}
