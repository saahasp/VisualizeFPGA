// Stand-in for the engine's analyzeGateDepth (SPEC § Phase 10, Engineer A) until integration.
// The lead replaces the export in engine.ts with src/engine/timing; nothing else depends on this file.
// Topological longest path over the gate cells (unit delay), no recursion.
import { srcLines } from '../../shared/hierarchy.ts'
import type { AnalyzeGateDepthFn, BitId, GatePath, PathKind, YosysCell } from '../../shared/types.ts'

const isReg = (c: YosysCell) => c.type.startsWith('$_DFF')
const isGate = (c: YosysCell) => c.type.startsWith('$_') && !isReg(c)
const dir = (c: YosysCell, pin: string) =>
  c.port_directions?.[pin] ?? (pin === 'Y' || pin === 'Q' ? 'output' : 'input')

type Start = { port: string; bit: number } | { cell: string }

export const analyzeGateDepth: AnalyzeGateDepthFn = (netlist, top) => {
  const mod = netlist.modules[top]
  if (!mod) return { paths: [] }
  const starts = new Map<BitId, Start>()
  for (const [port, p] of Object.entries(mod.ports))
    if (p.direction !== 'output')
      p.bits.forEach((b, i) => typeof b === 'number' && starts.set(b, { port, bit: i }))
  const gates: string[] = []
  const driver = new Map<BitId, string>()
  for (const [name, c] of Object.entries(mod.cells)) {
    if (isReg(c))
      for (const b of c.connections.Q ?? []) if (typeof b === 'number') starts.set(b, { cell: name })
    if (!isGate(c)) continue
    gates.push(name)
    for (const [pin, bits] of Object.entries(c.connections))
      if (dir(c, pin) === 'output') for (const b of bits) if (typeof b === 'number') driver.set(b, name)
  }
  const inputs = (name: string) =>
    Object.entries(mod.cells[name].connections)
      .filter(([pin]) => dir(mod.cells[name], pin) === 'input')
      .flatMap(([, bits]) => bits.filter((b): b is BitId => typeof b === 'number'))

  // Kahn's algorithm over gate -> gate edges.
  const pending = new Map<string, number>()
  const users = new Map<string, string[]>()
  for (const g of gates) {
    let n = 0
    for (const b of inputs(g)) {
      const d = driver.get(b)
      if (d === undefined) continue
      n++
      const list = users.get(d)
      if (list) list.push(g)
      else users.set(d, [g])
    }
    pending.set(g, n)
  }
  const depth = new Map<string, number>()
  const via = new Map<string, BitId>() // the input bit on the deepest route into this gate
  const order = gates.filter((g) => pending.get(g) === 0)
  for (let i = 0; i < order.length; i++) {
    const g = order[i]
    let best = -1
    for (const b of inputs(g)) {
      const d = driver.get(b)
      const v = d !== undefined ? (depth.get(d) ?? -1) : starts.has(b) ? 0 : -1
      if (v > best) {
        best = v
        via.set(g, b)
      }
    }
    if (best >= 0) depth.set(g, best + 1)
    for (const u of users.get(g) ?? []) {
      const n = pending.get(u)! - 1
      pending.set(u, n)
      if (n === 0) order.push(u)
    }
  }

  const ends: { bit: BitId; to: GatePath['to'] }[] = []
  for (const [port, p] of Object.entries(mod.ports))
    if (p.direction === 'output')
      p.bits.forEach((b, i) => typeof b === 'number' && ends.push({ bit: b, to: { port, bit: i } }))
  for (const [name, c] of Object.entries(mod.cells))
    if (isReg(c))
      for (const [pin, bits] of Object.entries(c.connections))
        if (pin !== 'C' && pin !== 'Q')
          for (const b of bits) if (typeof b === 'number') ends.push({ bit: b, to: { cell: name } })

  const best = new Map<PathKind, GatePath>()
  for (const e of ends) {
    const last = driver.get(e.bit)
    if (last === undefined || !depth.has(last)) continue
    const cells: string[] = []
    const bits: BitId[] = [e.bit]
    for (let g: string | undefined = last; g !== undefined;) {
      cells.push(g)
      const b: BitId = via.get(g)!
      bits.push(b)
      g = driver.get(b)
    }
    cells.reverse()
    bits.reverse()
    const from = starts.get(bits[0])!
    const kind: PathKind = `${'cell' in from ? 'reg' : 'in'}-to-${'cell' in e.to ? 'reg' : 'out'}`
    const prev = best.get(kind)
    if (prev && prev.cells.length >= cells.length) continue
    const lines = [...new Set(cells.flatMap((c) => srcLines(mod.cells[c].attributes?.src)))]
    best.set(kind, { kind, cells, bits, from, to: e.to, lines: lines.sort((a, b) => a - b) })
  }
  return { paths: [...best.values()].sort((a, b) => b.cells.length - a.cells.length) }
}
