import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { PDFViewer, type Viewer } from '@embedpdf/viewer-react'
import { InteractionToken } from '@embedpdf/plugin-interaction/contract/host'
import { StageToken } from '@embedpdf/plugin-stage/contract/host'
import { pdfTheme } from './pdfTheme'
import type {PdfHost} from './notes/notebook'

const features = {
  'documents.open': false,
  'documents.tabs': false,
  comments: false,
  signatures: false,
  outline: false,
}
const plugins = {
  // Some publisher PDFs install a destination-form /OpenAction after the viewer opens.
  // The application's evidence page or saved reading position takes precedence.
  actions: { openSequence: 'off' as const },
  stage: { panFallback: false },
  interaction: { defaultTool: 'pointer' },
  commands: {
    disabledCommands: [
      'page:extract', 'history:undo', 'history:redo', 'view:fullscreen',
      'tool:pan', 'tool:pointer', 'tool:zoom',
    ],
  },
}

export default function DocumentPdf({ doc, active, target, onPage, onPoint, onHost }: {
  onHost:(host:PdfHost|null)=>void
  doc: string; active:boolean; target: { page: number; box?: readonly [number, number, number, number] }; onPage: (page: number) => void
  onPoint?: (page: number, x: number, y: number, input: 'tap' | 'scroll') => void
}) {
  const [viewer, setViewer] = useState<Viewer | null>(null)
  const [documentId, setDocumentId] = useState('')
  const [error, setError] = useState(false)
  const notify = useEffectEvent((page:number)=>{ if (active) onPage(page) })
  const tap = useRef<{x: number; y: number; hit?: [number, number, number]} | null>(null)
  const surface = useRef<HTMLDivElement>(null)
  useEffect(()=>{
    if(!viewer||!documentId||!surface.current)return
    onHost({viewer,id:documentId,surface:surface.current})
    return ()=>onHost(null)
  },[viewer,documentId,onHost])
  const readingPoint = useEffectEvent((page: number, x: number, y: number) => onPoint?.(page, x, y, 'scroll'))

  useEffect(() => {
    if (!viewer) return
    let offPage: (() => void) | undefined
    const open = (id: string) => {
      offPage?.()
      const stage = viewer.forDocument(id).get('stage')
      offPage = stage.onPageChanged(({ pageIndex }) => notify(pageIndex + 1))
      setDocumentId(id)
    }
    const offOpen = viewer.documents.onOpened(({ documentId }) => open(documentId))
    const fail = () => {
      setError(true)
      setViewer(null)
      setDocumentId('')
    }
    const offFail = viewer.documents.onOpenFailed(fail)
    const active = viewer.documents.getActive()
    if (active?.status === 'ready') open(active.id)
    if (active?.status === 'error') fail()
    return () => { offPage?.(); offOpen(); offFail() }
  }, [viewer])

  useEffect(() => {
    if (!viewer || !documentId) return
    const scope = viewer.forDocument(documentId)
    // Observe the main page surface's normalized hit before the viewer handles text selection or links.
    return scope.get(InteractionToken).registerHandler({
      id: 'reading-section', priority: Number.MAX_SAFE_INTEGER,
      enabledFor: tool => tool.id === 'pointer',
      onPointerDown(sample) {
        if (tap.current && sample.page && !sample.gesture) {
          const {ref, point} = sample.page
          const page = viewer.documents.getPage(ref, documentId)
          if (page && page.size.width > 0 && page.size.height > 0) {
            tap.current.hit = [page.index + 1, point.x / page.size.width * 1000, point.y / page.size.height * 1000]
          }
        }
        return false
      },
    }, {source: scope.get(StageToken).getLensId()})
  }, [viewer, documentId])

  useEffect(() => {
    const element = surface.current
    if (!viewer || !documentId || !element) return
    const stage = viewer.forDocument(documentId).get('stage')
    const {documents} = viewer
    let before: ReturnType<typeof stage.getCamera> | null = null
    let timer: ReturnType<typeof setTimeout>
    function cancel() {
      clearTimeout(timer)
      before = null
    }
    function settled() {
      if (!before) return
      if (stage.isMoving()) {
        timer = setTimeout(settled, 80)
        return
      }
      const camera = stage.getCamera(), start = before
      before = null
      if (camera.zoom !== start.zoom || (camera.x === start.x && camera.y === start.y)) return
      // A spot above center follows the reading line and avoids the gutter of a two-column paper.
      const {width, height} = stage.getViewportSize()
      const hit = stage.getPageAt({x: width * 0.4, y: height * 0.4})
      if (!hit) return
      const page = documents.getPage(hit.ref, documentId)
      if (page && page.index === stage.getCurrentPageIndex()) {
        readingPoint(page.index + 1, hit.point.x * 1000 / page.size.width, hit.point.y * 1000 / page.size.height)
      }
    }
    function track() {
      before ??= stage.getCamera()
      clearTimeout(timer)
      timer = setTimeout(settled, 80)
    }
    const listeners = new AbortController()
    const options = {capture: true, passive: true, signal: listeners.signal}
    element.addEventListener('wheel', e => { if (!e.ctrlKey && !e.metaKey) track() }, options)
    element.addEventListener('pointerdown', cancel, options)
    element.addEventListener('pointermove', e => { if (e.isPrimary && e.buttons === 1) track() }, options)
    element.addEventListener('keydown', e => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(e.key)) track()
      else cancel()
    }, options)
    // Reflow and zoom can move the camera without moving the reader to another section.
    const offSize = stage.onViewportChanged(cancel), offZoom = stage.onZoomChanged(cancel)
    return () => { cancel(); listeners.abort(); offSize(); offZoom() }
  }, [viewer, documentId, target])

  useEffect(() => {
    if (!active || !viewer || !documentId) return
    const document = viewer.documents.getActive()
    if (document?.id === documentId && document.status === 'ready') {
      const index = Math.min(document.pageCount, Math.max(1, target.page)) - 1
      const stage = viewer.forDocument(documentId).get('stage')
      const page = viewer.documents.getPage(index, documentId)
      const box = target.box
      if (page && box && box.every(n => Number.isFinite(n) && n >= 0 && n <= 1000) && box[0] < box[2] && box[1] < box[3]) {
        const {width, height} = page.size
        const rect = {x:box[0]*width/1000, y:box[1]*height/1000, width:(box[2]-box[0])*width/1000, height:(box[3]-box[1])*height/1000}
        stage.reveal(index, {rect, zoom:'keep', align:{x:'center',y:'center'}, behavior:'instant'})
      } else stage.goToPage(index, { behavior: 'instant' })
    }
  }, [viewer, documentId, target, active])

  return <div className="knowledge-pdf" ref={surface}
    onPointerDownCapture={e => { tap.current = e.isPrimary && e.button === 0 ? {x:e.clientX, y:e.clientY} : null }}
    onPointerMoveCapture={e => {
      if (tap.current && Math.hypot(e.clientX-tap.current.x, e.clientY-tap.current.y) > 6) tap.current = null
    }}
    onPointerCancelCapture={() => { tap.current = null }}
    onClickCapture={() => {
      const hit = tap.current?.hit
      tap.current = null
      if (hit) onPoint?.(...hit,'tap')
    }}>
    {error ? <div className="knowledge-empty" role="alert"><p>阅读器无法打开文档。</p>
      <button type="button" onClick={() => setError(false)}>重新载入 PDF</button>
    </div> : <PDFViewer src={'/api/jobs/' + doc + '/pdf'} readOnly theme={pdfTheme} features={features} plugins={plugins}
      onReady={setViewer} style={{ display: 'block', height: '100%' }}/>}
  </div>
}
