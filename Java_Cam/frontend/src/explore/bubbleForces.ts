import { forceCollide, forceSimulation } from 'd3-force'
import { packSiblings } from 'd3-hierarchy'

export type BubbleBody = { id: string; x: number; y: number; r: number; baseR: number; vx: number; vy: number }
type Particle = BubbleBody & {
  weight: number
  phase: number
  homeX: number
  homeY: number
  fx: number | null
  fy: number | null
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

export function createBubbleForces(
  topics: readonly { id: string; paperCount: number }[],
  width: number,
  height: number,
  onFrame: (nodes: readonly BubbleBody[], pointerNearby: boolean) => void,
  reducedMotion = false,
  centerX = width / 2,
) {
  const nodes: Particle[] = topics.filter(t => Number.isFinite(t.paperCount) && t.paperCount > 0)
    .map((t, i) => ({
      id: t.id, weight: Math.sqrt(t.paperCount), phase: i * 2.399963,
      homeX: 0, homeY: 0, x: 0, y: 0, r: 0, baseR: 0, vx: 0, vy: 0, fx: null, fy: null,
    }))
  const byId = new Map(nodes.map(n => [n.id, n]))
  const largest = Math.max(0, ...nodes.map(n => n.weight))
  // Pack a stable set of anchors. The padding belongs to the layout only, so visible
  // disk area remains proportional to the paper count at every viewport size.
  const sites = packSiblings(nodes.map(node => ({ node, r: node.weight + largest * .018 }))
    .sort((a, b) => b.r - a.r || a.node.id.localeCompare(b.node.id)))
  const angle = -.35
  for (const site of sites) {
    const { x, y } = site
    site.x = x * Math.cos(angle) - y * Math.sin(angle)
    site.y = x * Math.sin(angle) + y * Math.cos(angle)
  }

  let gap = 0
  let active = true
  let disposed = false
  let hovered: string | null = null
  let pointer: {x: number; y: number} | null = null
  let pinned: Particle | undefined
  let animation = 0
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let hotUntil = 0
  let driftTime = 0

  const collisionRadius = (n: Particle) => n.r + gap / 2
  const collision = forceCollide<Particle>(collisionRadius).strength(1).iterations(4)
  const simulation = forceSimulation(nodes).stop().alphaDecay(0).velocityDecay(.32)
    .force('anchor', () => {
      const size = Math.min(width, height)
      const drift = reducedMotion ? 0 : size * .005
      for (const n of nodes) {
        let targetX = n.homeX + drift * Math.sin(driftTime * .82 + n.phase)
        let targetY = n.homeY + drift * Math.cos(driftTime * .66 + n.phase * 1.3)
        if (pointer) {
          const dx = n.homeX - pointer.x, dy = n.homeY - pointer.y
          const distance = Math.hypot(dx, dy)
          const reach = n.baseR + size * .16
          if (distance < reach) {
            // Let nearby disks yield, but keep the one under the cursor within its hover rim.
            const travel = Math.min(n.baseR * (hovered === n.id ? .07 : .65), size * .078)
            const falloff = 1 - (distance / reach) ** 2
            const offset = travel * falloff ** 2 / Math.max(distance, n.baseR * .5)
            targetX += dx * offset
            targetY += dy * offset
          }
        }
        n.vx += (targetX - n.x) * .13
        n.vy += (targetY - n.y) * .13
      }
    })
    .force('collision', collision)

  function layout(w: number, h: number, center: number) {
    width = Math.max(1, w)
    height = Math.max(1, h)
    centerX = center
    if (!sites.length) return
    const stretchX = clamp(Math.sqrt(width / height), 1, 1.15)
    const stretchY = clamp(Math.sqrt(height / width), 1, 1.3)
    const left = Math.min(...sites.map(s => s.x * stretchX - s.node.weight))
    const right = Math.max(...sites.map(s => s.x * stretchX + s.node.weight))
    const top = Math.min(...sites.map(s => s.y * stretchY - s.node.weight))
    const bottom = Math.max(...sites.map(s => s.y * stretchY + s.node.weight))
    const scale = .91 * Math.min(width / (right - left), height / (bottom - top))
    // Keep the cluster on the page's reading axis while either side rail moves.
    // A narrow canvas still needs enough room for its outermost bubbles.
    const halfSpan = (right - left) * scale / 2 + Math.min(width, height) * .025
    const originX = clamp(centerX, halfSpan, width - halfSpan)
    gap = Math.min(width, height) * .005
    for (const site of sites) {
      const n = site.node
      const r = n.weight * scale
      const ratio = n.baseR ? r / n.baseR : 1
      const homeX = originX + (site.x * stretchX - (left + right) / 2) * scale
      const homeY = height / 2 + (site.y * stretchY - (top + bottom) / 2) * scale
      n.r = n.baseR ? n.r * ratio : r
      n.baseR = r
      n.x = homeX + (n.x - n.homeX) * ratio
      n.y = homeY + (n.y - n.homeY) * ratio
      n.homeX = homeX
      n.homeY = homeY
      n.vx *= ratio
      n.vy *= ratio
      constrain(n)
      if (n === pinned) { n.fx = n.x; n.fy = n.y }
    }
    collision.radius(collisionRadius)
  }

  function constrain(n: Particle) {
    n.x = clamp(n.x, n.r, width - n.r)
    n.y = clamp(n.y, n.r, height - n.r)
  }

  // Prefer the nearest point on the held disk's rim that leaves room for neighbors.
  function pushFromPointer(held: Particle, neighbor: Particle, angle: number, separation: number) {
    let bestCost = Infinity
    let bestX = neighbor.x
    let bestY = neighbor.y
    for (let k = 0; k < 48; k++) {
      const offset = Math.ceil(k / 2) * (k % 2 ? 1 : -1) * Math.PI / 24
      const x = held.x + Math.cos(angle + offset) * separation
      const y = held.y + Math.sin(angle + offset) * separation
      if (x < neighbor.r || x > width - neighbor.r || y < neighbor.r || y > height - neighbor.r) continue
      let cost = ((x - neighbor.x) ** 2 + (y - neighbor.y) ** 2) * .3
      if (cost >= bestCost) continue
      for (const other of nodes) {
        if (other === held || other === neighbor) continue
        const depth = neighbor.r + other.r + gap - Math.hypot(x - other.x, y - other.y)
        if (depth > 0) cost += depth ** 2
      }
      if (cost < bestCost) {
        bestCost = cost
        bestX = x
        bestY = y
      }
    }
    neighbor.x = bestX
    neighbor.y = bestY
  }

  // D3 distributes the collision impulse between both disks. During a drag the
  // pinned disk cannot accept its share. Project its contacts explicitly, then
  // relax contacts between its neighbors.
  function resolveDragContacts(held: Particle) {
    for (let pass = 0; pass < 16; pass++) {
      let contact = false
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = nodes[i]
          const b = nodes[j]
          const dx = b.x - a.x
          const dy = b.y - a.y
          const distance = Math.hypot(dx, dy)
          const separation = a.r + b.r + gap
          const overlap = separation - distance
          if (overlap < .05) continue
          contact = true
          const angle = distance > .001 ? Math.atan2(dy, dx) : Math.atan2(b.homeY - a.homeY, b.homeX - a.homeX)
          if (a === held) pushFromPointer(held, b, angle, separation)
          else if (b === held) pushFromPointer(held, a, angle + Math.PI, separation)
          else {
            const aShare = b.r ** 2 / (a.r ** 2 + b.r ** 2)
            const moveX = Math.cos(angle) * overlap
            const moveY = Math.sin(angle) * overlap
            a.x -= moveX * aShare
            a.y -= moveY * aShare
            b.x += moveX * (1 - aShare)
            b.y += moveY * (1 - aShare)
            constrain(a)
            constrain(b)
          }
        }
      }
      if (!contact) break
    }
  }

  function step(instant: boolean) {
    let changed = false
    for (const n of nodes) {
      const target = n.baseR * (n.id === hovered ? 1.09 : 1)
      if (n.r === target) continue
      n.r = instant || Math.abs(target - n.r) < .015 ? target : n.r + (target - n.r) * .2
      changed = true
    }
    if (changed) collision.radius(collisionRadius)
    simulation.tick()
    for (const n of nodes) constrain(n)
    if (pinned) resolveDragContacts(pinned)
  }

  function cancelFrame() {
    cancelAnimationFrame(animation)
    clearTimeout(idleTimer)
    animation = 0
    idleTimer = undefined
  }

  function queue() {
    if (!active || disposed || !nodes.length || animation || idleTimer !== undefined) return
    animation = requestAnimationFrame(frame)
  }

  function frame(now: number) {
    animation = 0
    if (!active || disposed) return
    driftTime = now / 1000
    step(reducedMotion)
    onFrame(nodes, pointer !== null)
    if (!active || disposed || reducedMotion) return
    if (now < hotUntil || pinned) queue()
    else idleTimer = setTimeout(() => {
      idleTimer = undefined
      queue()
    }, 48)
  }

  function wake() {
    if (!active || disposed) return
    if (reducedMotion) {
      cancelFrame()
      for (const n of nodes) {
        n.x = n.fx ?? n.homeX
        n.y = n.fy ?? n.homeY
        n.vx = n.vy = 0
      }
      // Resolve the final hover/drag geometry before painting a single frame.
      for (let i = 0; i < 30; i++) step(true)
      onFrame(nodes, false)
      return
    }
    clearTimeout(idleTimer)
    idleTimer = undefined
    hotUntil = performance.now() + 1100
    queue()
  }

  layout(width, height, centerX)
  if (!reducedMotion) {
    for (const n of nodes) {
      const dx = n.homeX - width / 2
      const dy = n.homeY - height / 2
      const spread = Math.min(.032, 7 / (Math.hypot(dx, dy) || 1))
      n.x += dx * spread
      n.y += dy * spread
      constrain(n)
    }
    hotUntil = performance.now() + 800
  }
  queue()
  return {
    nodes: nodes as readonly BubbleBody[],
    setPointer(point: {x: number; y: number} | null) {
      if (reducedMotion || !active || disposed || (!point && !pointer)) return
      pointer = point
      wake()
    },
    hover(id: string | null) {
      if (hovered === id) return
      hovered = id
      wake()
    },
    drag(id: string, x: number, y: number) {
      const n = byId.get(id)
      if (!n || !active || disposed) return
      if (pinned && pinned !== n) pinned.fx = pinned.fy = null
      pinned = n
      n.x = n.fx = clamp(x, n.r, width - n.r)
      n.y = n.fy = clamp(y, n.r, height - n.r)
      n.vx = n.vy = 0
      wake()
    },
    release() {
      if (!pinned) return
      pinned.fx = pinned.fy = null
      pinned = undefined
      wake()
    },
    resize(w: number, h: number, center: number) {
      if (disposed || !(w > 0 && h > 0) || (w === width && h === height && center === centerX)) return
      pointer = null
      layout(w, h, center)
      if (active) wake()
      if (!active || !reducedMotion) onFrame(nodes, false)
    },
    setActive(enabled: boolean) {
      if (active === enabled || disposed) return
      active = enabled
      if (active) wake()
      else {
        pointer = null
        cancelFrame()
      }
    },
    setReducedMotion(reduce: boolean) {
      if (reducedMotion === reduce) return
      reducedMotion = reduce
      pointer = null
      wake()
    },
    dispose() {
      disposed = true
      cancelFrame()
      simulation.stop()
    },
  }
}
