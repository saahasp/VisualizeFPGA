// Runs ELK on the converted graph and flattens the result into something cheap to draw.
// Layout depends only on the netlist module object and is cached per object.
import { ElkRunner, LayoutCancelled } from './elk.ts'
import type { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api.js'
import type { Bit, HierarchyNode, YosysModule } from '../../shared/types.ts'
import { netlistToElk, type BoxMeta, type HierarchyOptions, type NodeMeta } from './graph.ts'

export type PlacedNode = NodeMeta & { x: number; y: number; width: number; height: number }
/** An expanded instance box, in root coordinates. */
export type PlacedBox = BoxMeta & { x: number; y: number; width: number; height: number }

export interface PlacedEdge {
  id: string
  bit: Bit
  /** SVG path data (orthogonal polyline). */
  d: string
  junctions: { x: number; y: number }[]
}

export interface NetLabel {
  net: number
  text: string
  x: number
  y: number
}

export interface Layout {
  width: number
  height: number
  nodes: PlacedNode[]
  /** Expanded instance boxes, outermost first. Empty for flat designs. */
  boxes: PlacedBox[]
  edges: PlacedEdge[]
  labels: NetLabel[]
}

function edgePath(e: ElkExtendedEdge): { d: string; start?: { x: number; y: number } } {
  let d = ''
  let start: { x: number; y: number } | undefined
  for (const s of e.sections ?? []) {
    start ??= s.startPoint
    d += `M${s.startPoint.x},${s.startPoint.y}`
    for (const p of s.bendPoints ?? []) d += `L${p.x},${p.y}`
    d += `L${s.endPoint.x},${s.endPoint.y}`
  }
  return { d, start }
}

/** The gate view's worker: one layout at a time, a new one cancels the running one (Phase 8). */
const gates = new ElkRunner()
/** Removes the running layout's cache entry (so a cancelled layout is never handed out again). */
let uncache: (() => void) | undefined

/** Stop the running gate layout, if any (its promise rejects with LayoutCancelled). */
export function cancelLayout(): void {
  uncache?.()
  uncache = undefined
  gates.cancel()
}

export { LayoutCancelled }

export async function computeLayout(mod: YosysModule, opts: HierarchyOptions = {}): Promise<Layout> {
  const t0 = performance.now()
  const conv = netlistToElk(mod, opts)
  const out: ElkNode = await gates.layout(conv.graph)
  // Visible in the browser's performance timeline (and used to measure Phase 8 targets).
  performance.measure?.(`gate layout (${conv.nodes.size} nodes)`, { start: t0 })

  // Coordinates are absolute: flat graphs have no nesting, hierarchical ones use elk.json.shapeCoords ROOT.
  const nodes: PlacedNode[] = []
  const boxes: PlacedBox[] = []
  const walk = (list: ElkNode[]) => {
    for (const n of list) {
      const rect = { x: n.x ?? 0, y: n.y ?? 0, width: n.width ?? 0, height: n.height ?? 0 }
      const box = conv.boxes.get(n.id)
      if (box) {
        boxes.push({ ...box, ...rect })
        walk(n.children ?? [])
      } else nodes.push({ ...conv.nodes.get(n.id)!, ...rect })
    }
  }
  walk(out.children ?? [])

  const labels: NetLabel[] = []
  const labelled = new Set<number>()
  const edges: PlacedEdge[] = (out.edges ?? []).map((e) => {
    const meta = conv.edges.get(e.id)!
    const { d, start } = edgePath(e)
    const bit = meta.bit
    if (typeof bit === 'number' && start && !labelled.has(bit)) {
      const text = conv.netLabels.get(bit)
      if (text) {
        labelled.add(bit)
        labels.push({ net: bit, text, x: start.x + 4, y: start.y - 4 })
      }
    }
    return { id: e.id, bit, d, junctions: e.junctionPoints ?? [] }
  })

  return { width: out.width ?? 0, height: out.height ?? 0, nodes, boxes, edges, labels }
}

const FLAT = {} as HierarchyNode
const cache = new WeakMap<YosysModule, WeakMap<HierarchyNode, Map<string, Promise<Layout>>>>()

/** Cache key of a collapsed set (order-independent). */
export const collapsedKey = (c: ReadonlySet<string> | undefined): string =>
  c ? [...c].sort().join('\n') : ''

/**
 * Memoized per (module object, hierarchy object, collapsed set): the same netlist is laid out once per
 * collapse state, no matter how often values change.
 */
function slot(mod: YosysModule, opts: HierarchyOptions) {
  const h = opts.hierarchy?.children.length ? opts.hierarchy : FLAT
  let perMod = cache.get(mod)
  if (!perMod) cache.set(mod, (perMod = new WeakMap()))
  let perHier = perMod.get(h)
  if (!perHier) perMod.set(h, (perHier = new Map()))
  const key = h === FLAT ? '' : collapsedKey(opts.collapsed)
  const map = perHier
  const effective: HierarchyOptions = h === FLAT ? {} : opts
  return {
    get: () => map.get(key),
    set: (p: Promise<Layout>) => {
      map.set(key, p)
      const drop = () => map.get(key) === p && map.delete(key)
      p.catch(drop)
      return drop
    },
    effective,
  }
}

export function layoutModule(mod: YosysModule, opts: HierarchyOptions = {}): Promise<Layout> {
  const s = slot(mod, opts)
  let p = s.get()
  if (!p) {
    cancelLayout()
    const drop = s.set((p = computeLayout(mod, s.effective)))
    uncache = drop
    const done = () => uncache === drop && (uncache = undefined)
    p.then(done, done)
  }
  return p
}

/** True while a gate layout is running in the worker. */
export const layoutRunning = (): boolean => gates.busy

/**
 * Phase 7: use a layout made earlier (a precomputed example layout) for this module/collapse state, so
 * no ELK run is needed. If `layout` rejects, a normal ELK layout is computed instead.
 */
export function seedLayout(mod: YosysModule, opts: HierarchyOptions, layout: Promise<Layout>): void {
  const s = slot(mod, opts)
  if (s.get()) return
  s.set(layout.catch(() => computeLayout(mod, s.effective)))
}
