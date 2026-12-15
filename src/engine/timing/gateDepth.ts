// Phase 10: logic depth of the gate-level netlist (SPEC.md § "Gate depth rules").
// Longest path with unit gate delay, computed once per start class (input ports / registers) in
// topological order (Kahn). Linear in netlist size, no recursion.
import { srcLines } from '../../shared/hierarchy.ts'
import type { AnalyzeGateDepthFn, Bit, BitId, GatePath, PathKind, YosysCell } from '../../shared/types.ts'

const NONE = -1

/** Start classes: paths from input port bits, paths from register outputs. */
const FROM_IN = 0
const FROM_REG = 1

/** Order used to break depth ties between kinds in the result. */
const KIND_ORDER: readonly PathKind[] = ['reg-to-reg', 'in-to-reg', 'reg-to-out', 'in-to-out']

export function isRegister(type: string): boolean {
  return type.startsWith('$_DFF_')
}

/** Register inputs that end a path: everything except the clock. */
function registerEndPins(cell: YosysCell<string>): string[] {
  return Object.keys(cell.connections)
    .filter((p) => p !== 'C' && cell.port_directions[p] === 'input')
    .sort()
}

interface Gate {
  name: string
  /** Input nets (in pin name order), NONE for constants. */
  inputs: number[]
  output: number
}

interface End {
  kind: PathKind
  net: BitId
  depth: number
  to: GatePath['to']
}

export const analyzeGateDepth: AnalyzeGateDepthFn = (netlist, top) => {
  const mod = netlist.modules[top]
  if (!mod) return { paths: [] }
  const net = (b: Bit | undefined): number => (typeof b === 'number' ? b : NONE)

  // --- Collect gates and registers; size arrays by the largest net id. --------------------------
  const gates: Gate[] = []
  const registers: { name: string; cell: YosysCell<string> }[] = []
  let maxNet = 1
  const see = (b: Bit) => {
    if (typeof b === 'number' && b > maxNet) maxNet = b
  }
  for (const p of Object.values(mod.ports)) p.bits.forEach(see)
  for (const name of Object.keys(mod.cells).sort()) {
    const cell = mod.cells[name] as YosysCell<string>
    for (const bits of Object.values(cell.connections)) bits.forEach(see)
    if (isRegister(cell.type)) {
      registers.push({ name, cell })
      continue
    }
    const pins = Object.keys(cell.connections).sort()
    const out = pins.find((p) => cell.port_directions[p] === 'output')
    if (out === undefined) continue
    const inputs = pins
      .filter((p) => cell.port_directions[p] === 'input')
      .map((p) => net(cell.connections[p][0]))
    gates.push({ name, inputs, output: net(cell.connections[out][0]) })
  }

  const size = maxNet + 1
  const driver = new Int32Array(size).fill(NONE) // net -> gate index
  gates.forEach((g, i) => {
    if (g.output !== NONE && driver[g.output] === NONE) driver[g.output] = i
  })

  // --- Starts: depth 0 for the start nets of each class. ------------------------------------------
  // depth[c][net]: longest gate count from a class-c start to `net`, NONE if unreachable.
  const depth = [new Int32Array(size).fill(NONE), new Int32Array(size).fill(NONE)]
  // pred[c][gate]: the input net the longest class-c path through `gate` comes from.
  const pred = [new Int32Array(gates.length).fill(NONE), new Int32Array(gates.length).fill(NONE)]
  const inputPortOf = new Map<BitId, { port: string; bit: number }>()
  const registerOf = new Map<BitId, string>()
  for (const [port, p] of Object.entries(mod.ports)) {
    if (p.direction === 'output') continue
    p.bits.forEach((b, bit) => {
      if (typeof b !== 'number' || driver[b] !== NONE) return
      if (!inputPortOf.has(b)) inputPortOf.set(b, { port, bit })
      depth[FROM_IN][b] = 0
    })
  }
  for (const { name, cell } of registers) {
    const q = net(cell.connections.Q?.[0])
    if (q === NONE || driver[q] !== NONE) continue
    if (!registerOf.has(q)) registerOf.set(q, name)
    depth[FROM_REG][q] = 0
  }

  // --- Topological order over gate-to-gate edges (Kahn); gates on a loop are never visited. -------
  const pending = new Int32Array(gates.length)
  const fanoutStart = new Int32Array(size + 1)
  gates.forEach((g) => {
    for (const n of g.inputs) if (n !== NONE) fanoutStart[n + 1]++
  })
  for (let n = 0; n < size; n++) fanoutStart[n + 1] += fanoutStart[n]
  const fanout = new Int32Array(fanoutStart[size])
  const fill = fanoutStart.slice(0, size)
  gates.forEach((g, i) => {
    for (const n of g.inputs) {
      if (n === NONE) continue
      fanout[fill[n]++] = i
      if (driver[n] !== NONE) pending[i]++
    }
  })
  const queue = new Int32Array(gates.length)
  let head = 0
  let tail = 0
  for (let i = 0; i < gates.length; i++) if (pending[i] === 0) queue[tail++] = i
  while (head < tail) {
    const i = queue[head++]
    const g = gates[i]
    for (let c = 0; c < 2; c++) {
      let best = NONE
      let from = NONE
      for (const n of g.inputs) {
        if (n !== NONE && depth[c][n] > best) {
          best = depth[c][n]
          from = n
        }
      }
      if (best !== NONE && g.output !== NONE && driver[g.output] === i) {
        depth[c][g.output] = best + 1
        pred[c][i] = from
      }
    }
    if (g.output === NONE || driver[g.output] !== i) continue
    for (let k = fanoutStart[g.output]; k < fanoutStart[g.output + 1]; k++) {
      const j = fanout[k]
      if (--pending[j] === 0) queue[tail++] = j
    }
  }

  // --- Ends, in a fixed order: output ports (declaration order, bit 0 first), then registers. -----
  const best = new Map<PathKind, End>()
  const consider = (c: number, toReg: boolean, n: number, to: GatePath['to']) => {
    if (n === NONE || depth[c][n] < 1) return
    const kind: PathKind =
      c === FROM_IN ? (toReg ? 'in-to-reg' : 'in-to-out') : toReg ? 'reg-to-reg' : 'reg-to-out'
    const cur = best.get(kind)
    if (!cur || depth[c][n] > cur.depth) best.set(kind, { kind, net: n, depth: depth[c][n], to })
  }
  for (const [port, p] of Object.entries(mod.ports)) {
    if (p.direction === 'input') continue
    p.bits.forEach((b, bit) => {
      for (let c = 0; c < 2; c++) consider(c, false, net(b), { port, bit })
    })
  }
  for (const { name, cell } of registers) {
    for (const pin of registerEndPins(cell)) {
      for (let c = 0; c < 2; c++) consider(c, true, net(cell.connections[pin][0]), { cell: name })
    }
  }

  // --- Walk each winner back to its start. --------------------------------------------------------
  const paths: GatePath[] = []
  for (const end of best.values()) {
    const c = end.kind.startsWith('in-') ? FROM_IN : FROM_REG
    const cells: string[] = []
    const bits: BitId[] = [end.net]
    let n = end.net
    while (depth[c][n] > 0) {
      const i = driver[n]
      cells.push(gates[i].name)
      n = pred[c][i]
      bits.push(n)
    }
    cells.reverse()
    bits.reverse()
    const from: GatePath['from'] = c === FROM_IN ? { ...inputPortOf.get(n)! } : { cell: registerOf.get(n)! }
    const lines = new Set<number>()
    for (const name of cells) for (const l of srcLines(mod.cells[name].attributes?.src)) lines.add(l)
    paths.push({
      kind: end.kind,
      cells,
      bits,
      from,
      to: end.to,
      lines: [...lines].sort((a, b) => a - b),
    })
  }
  paths.sort(
    (a, b) => b.cells.length - a.cells.length || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind),
  )
  return { paths }
}
