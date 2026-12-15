// FSM-D block diagram: the analysis netlist's non-$fsm cells as word-level blocks, one "Controller" block
// per FSM, top-level ports and constants; wires are word-level (one edge per contiguous source slice).
import { sharedLayout } from '../render/elk.ts'
import { sizeOptions } from '../render/graph.ts'
import type { ElkNode } from 'elkjs/lib/elk-api.js'
import type { Bit, DesignAnalysis, YosysCell } from '../../shared/types.ts'
import { inputLabels, outputLabels, vectorName } from './conditions.ts'

export type BlockKind = 'input' | 'output' | 'const' | 'alu' | 'mux' | 'reg' | 'cmp' | 'logic' | 'controller'
export type EdgeKind = 'data' | 'status' | 'control' | 'clock'

export interface Pin {
  id: string
  side: 'WEST' | 'EAST' | 'SOUTH'
  x: number
  y: number
  label?: string
  /** Status input / control output of a controller, mux select, register clock. */
  role?: 'status' | 'control' | 'select' | 'clock'
}

export interface Block {
  id: string
  kind: BlockKind
  /** Main text: port name, operator ("−", "=="), register name, cell type. */
  label: string
  /** Analysis-netlist cell name (datapath cells, controllers). */
  cell?: string
  type?: string
  /** Index into analysis.fsms (controllers). */
  fsm?: number
  width: number
  height: number
  pins: Pin[]
  /** Bits shown as this block's word value: register Q, port bits, constant bits. */
  valueBits?: Bit[]
}

export interface DpEdge {
  id: string
  from: { block: string; pin: string }
  to: { block: string; pin: string }
  /** Analysis-netlist bits carried (LSB-first). */
  bits: Bit[]
  kind: EdgeKind
}

export interface Datapath {
  blocks: Block[]
  edges: DpEdge[]
}

const ALU: Record<string, string> = { $add: '+', $sub: '−', $mul: '×', $div: '÷', $mod: '%', $neg: '−' }
const CMP: Record<string, string> = {
  $eq: '==',
  $eqx: '==',
  $ne: '!=',
  $nex: '!=',
  $lt: '<',
  $le: '≤',
  $gt: '>',
  $ge: '≥',
}
const LOGIC: Record<string, string> = {
  $and: '&',
  $or: '|',
  $xor: '^',
  $xnor: '~^',
  $not: '~',
  $logic_and: '&&',
  $logic_or: '||',
  $logic_not: '!',
  $reduce_and: '&',
  $reduce_or: '|',
  $reduce_xor: '^',
  $reduce_bool: 'bool',
  $shl: '<<',
  $shr: '>>',
  $sshl: '<<<',
  $sshr: '>>>',
}

export const isRegister = (type: string) =>
  /^\$(a|s|)?(dff|dffe|adffe|sdffe|sdffce|dffsr|dffsre|aldff|aldffe)$/.test(type)

function kindOf(type: string): BlockKind {
  if (type in ALU) return 'alu'
  if (type in CMP) return 'cmp'
  if (type === '$mux' || type === '$pmux') return 'mux'
  if (isRegister(type)) return 'reg'
  return 'logic'
}

const int = (s: string | undefined) => (s ? parseInt(s, 2) : 0)
const textW = (s: string) => Math.ceil(s.length * 6.8)
const W = (y: number, id: string, extra: Partial<Pin> = {}): Pin => ({ id, side: 'WEST', x: 0, y, ...extra })
const E = (x: number, y: number, id: string, extra: Partial<Pin> = {}): Pin => ({
  id,
  side: 'EAST',
  x,
  y,
  ...extra,
})

/** Inputs of a cell, split into sink "pins": $pmux B is split into one pin per case. */
function cellSinks(c: YosysCell<string>): { pin: string; bits: Bit[] }[] {
  const out: { pin: string; bits: Bit[] }[] = []
  for (const [p, bits] of Object.entries(c.connections)) {
    if (c.port_directions[p] === 'output') continue
    if (c.type === '$pmux' && p === 'B') {
      const w = int(c.parameters.WIDTH)
      for (let i = 0; i * w < bits.length; i++)
        out.push({ pin: `B${i}`, bits: bits.slice(i * w, (i + 1) * w) })
    } else out.push({ pin: p, bits })
  }
  return out
}

function cellBlock(
  name: string,
  c: YosysCell<string>,
  mod: DesignAnalysis['netlist']['modules'][string],
): Block {
  const kind = kindOf(c.type)
  const id = `c:${name}`
  if (kind === 'alu')
    return {
      id,
      kind,
      label: ALU[c.type],
      cell: name,
      type: c.type,
      width: 48,
      height: 72,
      pins: [W(18, 'A'), W(54, 'B'), E(48, 36, 'Y')],
    }
  if (kind === 'cmp')
    return {
      id,
      kind,
      label: CMP[c.type],
      cell: name,
      type: c.type,
      width: 46,
      height: 46,
      pins: [W(14, 'A'), W(32, 'B'), E(46, 23, 'Y')],
    }
  if (kind === 'mux') {
    const ins =
      c.type === '$pmux'
        ? [
            'A',
            ...cellSinks(c)
              .filter((s) => s.pin.startsWith('B'))
              .map((s) => s.pin),
          ]
        : ['A', 'B']
    const h = Math.max(48, 18 * ins.length + 14)
    return {
      id,
      kind,
      label: c.type === '$pmux' ? 'pmux' : 'mux',
      cell: name,
      type: c.type,
      width: 34,
      height: h,
      pins: [
        ...ins.map((p, i) =>
          W(14 + i * 18, p, {
            label: p === 'A' ? (c.type === '$pmux' ? 'def' : '0') : p === 'B' ? '1' : p.slice(1),
          }),
        ),
        { id: 'S', side: 'SOUTH', x: 17, y: h, role: 'select' },
        E(34, h / 2, 'Y'),
      ],
    }
  }
  if (kind === 'reg') {
    const q = c.connections.Q ?? []
    const regName = vectorName(mod, q) ?? 'reg'
    const extra = Object.keys(c.connections).filter(
      (p) => !['D', 'Q', 'CLK'].includes(p) && c.port_directions[p] !== 'output',
    )
    const h = 56 + extra.length * 16
    return {
      id,
      kind,
      label: regName,
      cell: name,
      type: c.type,
      width: Math.max(70, textW(regName) + 24),
      height: h,
      pins: [
        W(18, 'D', { label: 'D' }),
        ...extra.map((p, i) => W(36 + i * 16, p, { label: p })),
        W(h - 12, 'CLK', { role: 'clock' }),
        E(Math.max(70, textW(regName) + 24), 18, 'Q', { label: 'Q' }),
      ],
      valueBits: q,
    }
  }
  // Generic labeled box.
  const ins = cellSinks(c).map((s) => s.pin)
  const outs = Object.keys(c.connections).filter((p) => c.port_directions[p] === 'output')
  const label = LOGIC[c.type] ?? c.type.replace(/^\$/, '')
  const h = Math.max(30, 16 * Math.max(ins.length, outs.length) + 8)
  const w = Math.max(40, textW(label) + 16)
  return {
    id,
    kind,
    label,
    cell: name,
    type: c.type,
    width: w,
    height: h,
    pins: [
      ...ins.map((p, i) => W(12 + i * 16, p)),
      ...outs.map((p, i) => E(w, h / 2 + (i - (outs.length - 1) / 2) * 16, p)),
    ],
  }
}

export function extractDatapath(analysis: DesignAnalysis): Datapath {
  const mod = analysis.netlist.modules[analysis.top]
  const blocks: Block[] = []
  const edges: DpEdge[] = []
  /** bit -> its source (block, pin) */
  const driver = new Map<Bit, { block: string; pin: string }>()
  /** every sink: (block, pin, bits, kind) */
  const sinks: { block: string; pin: string; bits: Bit[]; kind: EdgeKind }[] = []

  const sinkBits = new Set<Bit>()
  for (const [, c] of Object.entries(mod.cells))
    for (const [p, bits] of Object.entries(c.connections))
      if (c.port_directions[p] !== 'output') bits.forEach((b) => sinkBits.add(b))
  for (const p of Object.values(mod.ports))
    if (p.direction === 'output') p.bits.forEach((b) => sinkBits.add(b))

  for (const [name, p] of Object.entries(mod.ports)) {
    const isOut = p.direction === 'output'
    const label = p.bits.length > 1 ? `${name}[${p.bits.length - 1}:0]` : name
    const w = textW(label) + 40
    const id = `${isOut ? 'o' : 'i'}:${name}`
    blocks.push({
      id,
      kind: isOut ? 'output' : 'input',
      label: name,
      width: w,
      height: 26,
      pins: [isOut ? W(13, 'A') : E(w, 13, 'Y')],
      valueBits: p.bits,
    })
    if (isOut) sinks.push({ block: id, pin: 'A', bits: p.bits, kind: 'data' })
    else
      p.bits.forEach((b) => typeof b === 'number' && !driver.has(b) && driver.set(b, { block: id, pin: 'Y' }))
  }

  analysis.fsms.forEach((fsm, fi) => {
    const c = mod.cells[fsm.cell]
    if (!c) return
    const id = `fsm:${fi}`
    const inL = inputLabels(fsm, mod)
    const outL = outputLabels(fsm, mod)
    const ctrlIn = c.connections.CTRL_IN ?? []
    const ctrlOut = c.connections.CTRL_OUT ?? []
    // Only control outputs that drive something (the old state-register feedback is gone after extraction).
    const outs = ctrlOut.map((b, i) => ({ b, i })).filter(({ b }) => sinkBits.has(b))
    const rows = Math.max(ctrlIn.length + 1, outs.length, 3)
    const width = 170
    const height = 46 + rows * 18
    const pins: Pin[] = [
      ...ctrlIn.map((_, i) => W(46 + i * 18, `i${i}`, { label: inL[i], role: 'status' as const })),
      W(height - 14, 'CLK', { role: 'clock' }),
      ...outs.map(({ i }, k) => E(width, 46 + k * 18, `o${i}`, { label: outL[i], role: 'control' as const })),
    ]
    blocks.push({
      id,
      kind: 'controller',
      label: `Controller · ${fsm.name}`,
      cell: fsm.cell,
      fsm: fi,
      width,
      height,
      pins,
    })
    ctrlIn.forEach((b, i) => sinks.push({ block: id, pin: `i${i}`, bits: [b], kind: 'status' }))
    if (c.connections.CLK) sinks.push({ block: id, pin: 'CLK', bits: c.connections.CLK, kind: 'clock' })
    outs.forEach(({ b, i }) => typeof b === 'number' && driver.set(b, { block: id, pin: `o${i}` }))
  })

  for (const [name, c] of Object.entries(mod.cells)) {
    if (c.type === '$fsm') continue
    const b = cellBlock(name, c, mod)
    blocks.push(b)
    for (const [p, bits] of Object.entries(c.connections))
      if (c.port_directions[p] === 'output')
        bits.forEach(
          (bit) => typeof bit === 'number' && !driver.has(bit) && driver.set(bit, { block: b.id, pin: p }),
        )
    for (const s of cellSinks(c))
      sinks.push({ block: b.id, pin: s.pin, bits: s.bits, kind: s.pin === 'CLK' ? 'clock' : 'data' })
  }

  // Wire every sink pin: one edge per contiguous run of bits from the same source; constants become a
  // small constant block per sink.
  let k = 0
  const fsmBlocks = new Set(blocks.filter((b) => b.kind === 'controller').map((b) => b.id))
  for (const s of sinks) {
    let run: { src: { block: string; pin: string } | null; bits: Bit[] } | null = null
    const flush = () => {
      if (!run) return
      let src = run.src
      if (!src) {
        const v = run.bits.map((b) => (typeof b === 'number' ? 'x' : b))
        const text = v.length === 1 ? v[0] : `${v.length}'b${[...v].reverse().join('')}`
        const id = `k:${k}`
        const w = textW(text) + 12
        blocks.push({
          id,
          kind: 'const',
          label: text,
          width: w,
          height: 18,
          pins: [E(w, 9, 'Y')],
          valueBits: run.bits,
        })
        src = { block: id, pin: 'Y' }
      }
      const kind: EdgeKind = s.kind === 'data' && fsmBlocks.has(src.block) ? 'control' : s.kind
      edges.push({ id: `e${k++}`, from: src, to: { block: s.block, pin: s.pin }, bits: run.bits, kind })
      run = null
    }
    for (const bit of s.bits) {
      const src = typeof bit === 'number' ? (driver.get(bit) ?? null) : null
      const same =
        run &&
        (run.src === null
          ? src === null
          : src !== null && run.src.block === src.block && run.src.pin === src.pin)
      if (!same) {
        flush()
        run = { src, bits: [] }
      }
      run!.bits.push(bit)
    }
    flush()
  }
  return { blocks, edges }
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export interface PlacedBlock extends Block {
  x: number
  y: number
}

export interface PlacedEdge extends DpEdge {
  d: string
  start: { x: number; y: number }
}

export interface DatapathLayout {
  width: number
  height: number
  blocks: PlacedBlock[]
  edges: PlacedEdge[]
}

export async function layoutDatapath(dp: Datapath): Promise<DatapathLayout> {
  const root: ElkNode = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.layered.spacing.nodeNodeBetweenLayers': '56',
      'elk.layered.spacing.edgeNodeBetweenLayers': '18',
      'elk.spacing.nodeNode': '30',
      'elk.spacing.edgeEdge': '9',
      // Same size rule as the gate view (NETWORK_SIMPLEX only where it is reliably fast).
      ...sizeOptions(dp.blocks.length),
      'elk.padding': '[top=24,left=24,bottom=24,right=24]',
    },
    children: dp.blocks.map((b) => ({
      id: b.id,
      width: b.width,
      height: b.height,
      ports: b.pins.map((p) => ({
        id: `${b.id}#${p.id}`,
        x: p.x,
        y: p.y,
        width: 0,
        height: 0,
        layoutOptions: { 'elk.port.side': p.side },
      })),
      layoutOptions: {
        'elk.portConstraints': 'FIXED_POS',
        ...(b.kind === 'input'
          ? { 'elk.layered.layering.layerConstraint': 'FIRST' }
          : b.kind === 'output'
            ? { 'elk.layered.layering.layerConstraint': 'LAST' }
            : {}),
      },
    })),
    edges: dp.edges.map((e) => ({
      id: e.id,
      sources: [`${e.from.block}#${e.from.pin}`],
      targets: [`${e.to.block}#${e.to.pin}`],
    })),
  }
  const out = await sharedLayout(root)
  const pos = new Map((out.children ?? []).map((c) => [c.id, c]))
  const byId = new Map((out.edges ?? []).map((e) => [e.id, e]))
  return {
    width: out.width ?? 0,
    height: out.height ?? 0,
    blocks: dp.blocks.map((b) => ({ ...b, x: pos.get(b.id)?.x ?? 0, y: pos.get(b.id)?.y ?? 0 })),
    edges: dp.edges.map((e) => {
      const le = byId.get(e.id) as {
        sections?: {
          startPoint: { x: number; y: number }
          endPoint: { x: number; y: number }
          bendPoints?: { x: number; y: number }[]
        }[]
      }
      let d = ''
      let start = { x: 0, y: 0 }
      for (const [i, s] of (le?.sections ?? []).entries()) {
        if (i === 0) start = s.startPoint
        d += `M${s.startPoint.x},${s.startPoint.y}`
        for (const p of s.bendPoints ?? []) d += `L${p.x},${p.y}`
        d += `L${s.endPoint.x},${s.endPoint.y}`
      }
      return { ...e, d, start }
    }),
  }
}

const cache = new WeakMap<DesignAnalysis, Promise<{ dp: Datapath; layout: DatapathLayout }>>()
export function layoutAnalysis(analysis: DesignAnalysis) {
  let p = cache.get(analysis)
  if (!p) {
    const dp = extractDatapath(analysis)
    p = layoutDatapath(dp).then((layout) => ({ dp, layout }))
    cache.set(analysis, p)
    p.catch(() => cache.delete(analysis))
  }
  return p
}
