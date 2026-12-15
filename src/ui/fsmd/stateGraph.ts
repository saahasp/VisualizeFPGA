// State transition diagram: one node per state, one arc per distinct from->to (parallel transitions
// merged, self-loops kept), laid out with ELK.
import ELK from 'elkjs/lib/elk.bundled.js'
import type { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api.js'
import type { BitId, FsmInfo, Logic, YosysModule, YosysNetlist } from '../../shared/types.ts'
import { conditionLabel, inputLabels, mergeConditions, resetInputIndex } from './conditions.ts'

export interface StateNode {
  index: number
  /** Enum name, or the code when the source used plain constants. */
  label: string
  code: string
  reset: boolean
}

export interface StateArc {
  id: string
  from: number
  to: number
  /** Indices into fsm.transitions merged into this arc. */
  transitions: number[]
  /** One condition per line. */
  lines: string[]
  /** Every transition on this arc requires the reset input = 1 (drawn de-emphasized). */
  isReset: boolean
}

export interface StateGraph {
  nodes: StateNode[]
  arcs: StateArc[]
}

export function buildStateGraph(fsm: FsmInfo, mod: YosysModule<string>): StateGraph {
  const labels = inputLabels(fsm, mod)
  const rst = resetInputIndex(fsm)
  const nodes = fsm.states.map((s, index) => ({
    index,
    label: s.name ?? s.code,
    code: s.code,
    reset: s.reset || fsm.resetState === index,
  }))
  const byPair = new Map<string, StateArc>()
  fsm.transitions.forEach((t, i) => {
    const key = `${t.from}>${t.to}`
    let arc = byPair.get(key)
    if (!arc) {
      arc = { id: `a${byPair.size}`, from: t.from, to: t.to, transitions: [], lines: [], isReset: true }
      byPair.set(key, arc)
    }
    arc.transitions.push(i)
    arc.isReset &&= rst >= 0 && t.when[rst] === '1'
  })
  for (const arc of byPair.values())
    arc.lines = mergeConditions(arc.transitions.map((i) => conditionLabel(fsm.transitions[i].when, labels)))
  return { nodes, arcs: [...byPair.values()] }
}

// ---------------------------------------------------------------------------
// Live state: which transition was just taken
// ---------------------------------------------------------------------------

/** Value of a status input in the gate-level sim, when it maps by name (ports, named wires). */
function inputValue(
  fsm: FsmInfo,
  i: number,
  gate: YosysNetlist,
  top: string,
  values: ReadonlyMap<BitId, Logic>,
): Logic {
  const s = fsm.inputs[i]
  const b = s.net ? gate.modules[top]?.netnames[s.net]?.bits[s.index] : undefined
  return typeof b === 'number' ? (values.get(b) ?? 'x') : 'x'
}

/**
 * The transition taken from `prev` to `cur` state: matched by (from, to) and, when several match, by the
 * status inputs sampled before the edge. Returns the arc and the transition index (or null).
 */
export function takenTransition(
  fsm: FsmInfo,
  graph: StateGraph,
  prev: number | null,
  cur: number | null,
  gate: YosysNetlist,
  top: string,
  prevValues: ReadonlyMap<BitId, Logic>,
): { arc: StateArc; transition: number | null } | null {
  if (prev === null || cur === null) return null
  const arc = graph.arcs.find((a) => a.from === prev && a.to === cur)
  if (!arc) return null
  const ins = fsm.inputs.map((_, i) => inputValue(fsm, i, gate, top, prevValues))
  const match = arc.transitions.filter((ti) =>
    fsm.transitions[ti].when.every((w, i) => w === '-' || ins[i] === 'x' || String(ins[i]) === w),
  )
  return { arc, transition: match.length === 1 ? match[0] : null }
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export const STATE_R = 34
const LINE_H = 14

const charW = 6.6
const labelSize = (lines: string[]) => ({
  width: Math.max(...lines.map((l) => l.length)) * charW + 8,
  height: lines.length * LINE_H + 4,
})

export interface PlacedState extends StateNode {
  cx: number
  cy: number
}

export interface PlacedArc extends StateArc {
  d: string
  /** Arrow head at the end: tip point and direction (unit vector). */
  tip: { x: number; y: number; dx: number; dy: number }
  label: { x: number; y: number; width: number; height: number }
}

export interface StateLayout {
  /** Bounding box (may start at negative coordinates: loops/labels above the top row). */
  x: number
  y: number
  width: number
  height: number
  states: PlacedState[]
  arcs: PlacedArc[]
}

const elk = new ELK()

function pathOf(e: ElkExtendedEdge): { d: string; pts: { x: number; y: number }[] } {
  let d = ''
  const pts: { x: number; y: number }[] = []
  for (const s of e.sections ?? []) {
    const bends = s.bendPoints ?? []
    d += `M${s.startPoint.x},${s.startPoint.y}`
    pts.push(s.startPoint)
    const rest = [...bends, s.endPoint]
    if (rest.length % 3 === 0) {
      // ELK splines: cubic Bezier control-point triples.
      for (let i = 0; i < rest.length; i += 3)
        d += `C${rest[i].x},${rest[i].y} ${rest[i + 1].x},${rest[i + 1].y} ${rest[i + 2].x},${rest[i + 2].y}`
    } else for (const p of rest) d += `L${p.x},${p.y}`
    pts.push(...rest)
  }
  return { d, pts }
}

export async function layoutStateGraph(graph: StateGraph): Promise<StateLayout> {
  const size = 2 * STATE_R
  const root: ElkNode = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.edgeRouting': 'SPLINES',
      'elk.layered.spacing.nodeNodeBetweenLayers': '70',
      'elk.spacing.nodeNode': '50',
      'elk.spacing.edgeLabel': '4',
      'elk.spacing.edgeEdge': '16',
      'elk.edgeLabels.inline': 'false',
      'elk.layered.edgeLabels.sideSelection': 'SMART_UP',
      'elk.padding': '[top=30,left=30,bottom=30,right=30]',
    },
    children: graph.nodes.map((n) => ({
      id: `s${n.index}`,
      width: size,
      height: size,
      layoutOptions: n.reset ? { 'elk.layered.layering.layerConstraint': 'FIRST' } : undefined,
    })),
    edges: graph.arcs.map((a) => ({
      id: a.id,
      sources: [`s${a.from}`],
      targets: [`s${a.to}`],
      labels: [{ id: `${a.id}l`, text: a.lines.join('\n'), ...labelSize(a.lines) }],
    })),
  }
  const out = await elk.layout(root)
  const pos = new Map((out.children ?? []).map((c) => [c.id, c]))
  const states: PlacedState[] = graph.nodes.map((n) => {
    const c = pos.get(`s${n.index}`)!
    return { ...n, cx: (c.x ?? 0) + STATE_R, cy: (c.y ?? 0) + STATE_R }
  })
  const arcs: PlacedArc[] = graph.arcs.map((a) => {
    const e = (out.edges ?? []).find((x) => x.id === a.id) as ElkExtendedEdge
    let { d, pts } = pathOf(e)
    const ls = labelSize(a.lines)
    const l = e.labels?.[0]
    if (!d) {
      // Defensive: draw a straight line / loop if ELK gave no route.
      const s = states[a.from]
      const t = states[a.to]
      pts = [
        { x: s.cx, y: s.cy - STATE_R },
        { x: t.cx, y: t.cy - STATE_R },
      ]
      d = `M${pts[0].x},${pts[0].y}L${pts[1].x},${pts[1].y}`
    }
    if (a.from === a.to) {
      // ELK's self-loops are tiny; draw a proper loop over the top of the circle instead.
      const s = states[a.from]
      const at = (deg: number, r: number) => ({
        x: s.cx + r * Math.cos((deg * Math.PI) / 180),
        y: s.cy + r * Math.sin((deg * Math.PI) / 180),
      })
      const p0 = at(-118, STATE_R)
      const c0 = at(-128, STATE_R * 2.5)
      const c1 = at(-52, STATE_R * 2.5)
      const p1 = at(-62, STATE_R)
      return {
        ...a,
        d: `M${p0.x},${p0.y}C${c0.x},${c0.y} ${c1.x},${c1.y} ${p1.x},${p1.y}`,
        tip: { x: p1.x, y: p1.y, dx: p1.x - c1.x, dy: p1.y - c1.y },
        label: {
          x: s.cx - ls.width / 2,
          y: s.cy - STATE_R * 2.05 - ls.height,
          width: ls.width,
          height: ls.height,
        },
      }
    }
    const end = pts[pts.length - 1]
    const before = pts[pts.length - 2] ?? end
    const len = Math.hypot(end.x - before.x, end.y - before.y) || 1
    return {
      ...a,
      d,
      tip: { x: end.x, y: end.y, dx: (end.x - before.x) / len, dy: (end.y - before.y) / len },
      label: { x: l?.x ?? end.x, y: l?.y ?? end.y, width: ls.width, height: ls.height },
    }
  })
  // Bounds: ELK's box, plus the custom loops/labels and the reset entry arrow left of the reset state.
  let x0 = 0
  let y0 = 0
  let x1 = out.width ?? 0
  let y1 = out.height ?? 0
  for (const a of arcs) {
    x0 = Math.min(x0, a.label.x - 10)
    y0 = Math.min(y0, a.label.y - 10)
    x1 = Math.max(x1, a.label.x + a.label.width + 10)
    y1 = Math.max(y1, a.label.y + a.label.height + 10)
  }
  for (const s of states) if (s.reset) x0 = Math.min(x0, s.cx - STATE_R - 70)
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0, states, arcs }
}

const cache = new WeakMap<FsmInfo, Promise<StateLayout>>()
/** Memoized per FsmInfo object. */
export function layoutFsm(fsm: FsmInfo, mod: YosysModule<string>): Promise<StateLayout> {
  let p = cache.get(fsm)
  if (!p) {
    p = layoutStateGraph(buildStateGraph(fsm, mod))
    cache.set(fsm, p)
    p.catch(() => cache.delete(fsm))
  }
  return p
}
