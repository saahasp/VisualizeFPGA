// Runs ELK on the converted graph and flattens the result into something cheap to draw.
// Layout depends only on the netlist module object and is cached per object.
import ELK from 'elkjs/lib/elk.bundled.js'
import type { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api.js'
import type { Bit, YosysModule } from '../../shared/types.ts'
import { netlistToElk, type NodeMeta } from './graph.ts'

export type PlacedNode = NodeMeta & { x: number; y: number; width: number; height: number }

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
  edges: PlacedEdge[]
  labels: NetLabel[]
}

const elk = new ELK()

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

export async function computeLayout(mod: YosysModule): Promise<Layout> {
  const conv = netlistToElk(mod)
  const out: ElkNode = await elk.layout(conv.graph)

  const nodes: PlacedNode[] = (out.children ?? []).map((n) => ({
    ...conv.nodes.get(n.id)!,
    x: n.x ?? 0,
    y: n.y ?? 0,
    width: n.width ?? 0,
    height: n.height ?? 0,
  }))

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

  return { width: out.width ?? 0, height: out.height ?? 0, nodes, edges, labels }
}

const cache = new WeakMap<YosysModule, Promise<Layout>>()

/** Memoized per module object: the same netlist is laid out once, no matter how often values change. */
export function layoutModule(mod: YosysModule): Promise<Layout> {
  let p = cache.get(mod)
  if (!p) {
    p = computeLayout(mod)
    cache.set(mod, p)
    p.catch(() => cache.delete(mod))
  }
  return p
}
