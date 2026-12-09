import './paneSplitters.css'

type Side = 'left' | 'right'
type Widths = Record<Side, number>
type Preferences = Record<Side, number | null>
type Divider = { element: HTMLElement | null; paneId: string; label: string }
type Dividers = Record<Side, Divider>
type Bounds = { width: number; paddingLeft: number; paddingRight: number; gap: number; outerSpace: number; defaults: Widths }

export function bindPaneSplitters(
  workspace: HTMLElement, dividers: Dividers, storageKey: string, applyWidths: (widths: Widths | null) => void,
) {
  const sides = ['left', 'right'] as const
  const adjustable = sides.filter(side => dividers[side].element)
  const minWidth = { left: 156, right: workspace.parentElement?.dataset.writing==='true'?294:188 }
  const desktop = window.matchMedia('(min-width: 861px)')
  const listeners = new AbortController()
  const events = { signal: listeners.signal }
  const preferred: Preferences = { left: null, right: null }
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    for (const side of sides) {
      if (Number.isFinite(saved?.[side]) && saved[side] > 0) preferred[side] = saved[side]
    }
  } catch { /* Storage is optional. */ }

  let box: Bounds | undefined
  let shown: Widths = { left: 0, right: 0 }
  let drag: { side: Side; id: number; startX: number; startWidth: number; previous: Preferences } | undefined
  function save() {
    try { localStorage.setItem(storageKey, JSON.stringify(preferred)) } catch { /* Session-only widths. */ }
  }
  function render() {
    if (!box) return
    if (adjustable.some(side => preferred[side] !== null)) {
      const desired = {...box.defaults}
      for (const side of adjustable) desired[side] = Math.max(minWidth[side], preferred[side] ?? desired[side])
      // Shrink only the portion above the minima when returning to a narrower desktop.
      const extra = desired.left + desired.right - minWidth.left - minWidth.right
      const ratio = extra ? Math.min(1, (box.outerSpace - minWidth.left - minWidth.right) / extra) : 1
      shown = {
        left: minWidth.left + (desired.left - minWidth.left) * ratio,
        right: minWidth.right + (desired.right - minWidth.right) * ratio,
      }
      applyWidths(shown)
    } else {
      applyWidths(null)
      shown = box.defaults
    }
    for (const side of adjustable) {
      const element = dividers[side].element!
      const x = side === 'left' ? box.paddingLeft + shown.left + box.gap / 2
        : box.width - box.paddingRight - shown.right - box.gap / 2
      const other = side === 'left' ? 'right' : 'left'
      element.style.left = x + 'px'
      element.setAttribute('aria-valuemin', String(minWidth[side]))
      element.setAttribute('aria-valuemax', String(Math.round(box.outerSpace - shown[other])))
      element.setAttribute('aria-valuenow', String(Math.round(shown[side])))
      element.setAttribute('aria-valuetext', Math.round(shown[side]) + ' 像素')
    }
  }
  function finish(cancelled: boolean) {
    if (!drag) return
    const { side, id, previous } = drag
    drag = undefined
    if (cancelled) Object.assign(preferred, previous)
    else save()
    const element = dividers[side].element!
    workspace.classList.remove('resizing-panes')
    element.classList.remove('dragging')
    if (element.hasPointerCapture(id)) element.releasePointerCapture(id)
    render()
  }
  function measure() {
    applyWidths(null)
    if (!desktop.matches || !workspace.clientWidth) {
      box = undefined
      finish(true)
      return
    }
    const style = getComputedStyle(workspace)
    const width = workspace.clientWidth, paddingLeft = parseFloat(style.paddingLeft), paddingRight = parseFloat(style.paddingRight)
    const gap = parseFloat(style.columnGap)
    const available = width - paddingLeft - paddingRight - gap * sides.length
    const centerMinimum = Math.min(420, Math.max(360, available * 0.4))
    const defaults: Widths = { left: 0, right: 0 }
    for (const side of sides) {
      // Navigation can replace the pane while retaining the workspace and separator.
      const pane = document.getElementById(dividers[side].paneId)
      if (!pane) return
      defaults[side] = pane.getBoundingClientRect().width
      if (!dividers[side].element) minWidth[side] = defaults[side]
    }
    box = { width, paddingLeft, paddingRight, gap, defaults, outerSpace: Math.max(minWidth.left + minWidth.right, available - centerMinimum) }
    render()
  }
  function resize(side: Side, desired: number) {
    if (!box) return
    const other = side === 'left' ? 'right' : 'left'
    preferred[side] = Math.max(minWidth[side], Math.min(desired, box.outerSpace - shown[other]))
    if (dividers[other].element && (preferred[other] ?? box.defaults[other]) > shown[other] + 0.5) preferred[other] = shown[other]
    render()
  }

  for (const side of sides) {
    const { element, paneId, label } = dividers[side]
    if (!element) continue
    const direction = side === 'left' ? 1 : -1
    element.tabIndex = 0
    element.setAttribute('role', 'separator')
    element.setAttribute('aria-orientation', 'vertical')
    element.setAttribute('aria-controls', paneId)
    element.setAttribute('aria-label', '调整' + label + '宽度')
    element.title = '拖动或使用左右方向键调整' + label + '宽度，双击恢复默认宽度'
    element.addEventListener('pointerdown', event => {
      if (!box || drag || event.button !== 0 || !event.isPrimary) return
      event.preventDefault()
      element.focus({ preventScroll: true })
      element.setPointerCapture(event.pointerId)
      drag = { side, id: event.pointerId, startX: event.clientX, startWidth: shown[side], previous: { ...preferred } }
      workspace.classList.add('resizing-panes')
      element.classList.add('dragging')
    }, events)
    element.addEventListener('pointermove', event => {
      if (drag?.id === event.pointerId && drag.side === side) resize(side, drag.startWidth + direction * (event.clientX - drag.startX))
    }, events)
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      element.addEventListener(type, event => {
        if (drag?.id === event.pointerId && drag.side === side) finish(type === 'pointercancel')
      }, events)
    }
    element.addEventListener('dblclick', () => {
      preferred[side] = null
      render()
      save()
    }, events)
    element.addEventListener('keydown', event => {
      if (!box) return
      const step = event.shiftKey ? 48 : 12
      let target: number
      switch (event.key) {
        case 'ArrowLeft': target = shown[side] - direction * step; break
        case 'ArrowRight': target = shown[side] + direction * step; break
        case 'Home': target = minWidth[side]; break
        case 'End': target = box.outerSpace; break
        default: return
      }
      event.preventDefault()
      resize(side, target)
      save()
    }, events)
  }
  const observer = new ResizeObserver(measure)
  observer.observe(workspace)
  desktop.addEventListener('change', measure, events)
  measure()
  return () => {
    listeners.abort()
    observer.disconnect()
    finish(true)
    applyWidths(null)
  }
}
