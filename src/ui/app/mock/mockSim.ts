// MOCK simulator — stands in for src/engine/sim until integration. Delete this folder afterwards.
// Small event-free evaluator following SPEC.md §Simulation semantics closely enough for the UI.
import { isAllowedCell } from '../../../shared/yosys.ts'
import type {
  Bit,
  BitId,
  CreateSimulatorFn,
  Logic,
  PortInfo,
  Simulator,
  YosysCell,
  YosysNetlist,
} from '../../../shared/types.ts'

const MAX_ITER = 1000

const not = (a: Logic): Logic => (a === 'x' ? 'x' : a ? 0 : 1)
const and = (a: Logic, b: Logic): Logic => (a === 0 || b === 0 ? 0 : a === 1 && b === 1 ? 1 : 'x')
const or = (a: Logic, b: Logic): Logic => (a === 1 || b === 1 ? 1 : a === 0 && b === 0 ? 0 : 'x')
const xor = (a: Logic, b: Logic): Logic => (a === 'x' || b === 'x' ? 'x' : a === b ? 0 : 1)
const mux = (a: Logic, b: Logic, s: Logic): Logic => (s === 0 ? a : s === 1 ? b : a === b ? a : 'x')

function toBits(value: number | Logic[], width: number): Logic[] {
  if (Array.isArray(value)) return Array.from({ length: width }, (_, i) => value[i] ?? 0)
  return Array.from({ length: width }, (_, i) => (Math.floor(value / 2 ** i) & 1) as 0 | 1)
}

export const createMockSimulator: CreateSimulatorFn = (netlist: YosysNetlist, top: string): Simulator => {
  const mod = netlist.modules[top]
  if (!mod) throw new Error(`Top module ${top} not found`)
  for (const [name, c] of Object.entries(mod.cells))
    if (!isAllowedCell(c.type)) throw new Error(`Unsupported cell ${c.type} (${name})`)

  const cells = Object.values(mod.cells)
  const comb = cells.filter((c) => !c.type.startsWith('$_DFF'))
  const ffs = cells.filter((c) => c.type.startsWith('$_DFF'))

  const nets = new Set<BitId>()
  const addBits = (bits: Bit[]) => bits.forEach((b) => typeof b === 'number' && nets.add(b))
  Object.values(mod.ports).forEach((p) => addBits(p.bits))
  Object.values(mod.netnames).forEach((n) => addBits(n.bits))
  cells.forEach((c) => Object.values(c.connections).forEach(addBits))

  // Power-up values from `init` attributes (binary string, LSB last).
  const init = new Map<BitId, Logic>()
  for (const n of Object.values(mod.netnames)) {
    const s = n.attributes.init
    if (!s) continue
    n.bits.forEach((b, i) => {
      const ch = s[s.length - 1 - i]
      if (typeof b === 'number' && (ch === '0' || ch === '1')) init.set(b, ch === '1' ? 1 : 0)
    })
  }

  const v = new Map<BitId, Logic>()
  const get = (b: Bit | undefined): Logic =>
    b === undefined ? 'x' : b === '0' ? 0 : b === '1' ? 1 : typeof b === 'number' ? (v.get(b) ?? 'x') : 'x'
  const pin = (c: YosysCell, p: string) => get(c.connections[p]?.[0])
  const out = (c: YosysCell, p: string) => c.connections[p]?.[0]

  const inputNets = new Set<BitId>()
  const ports: PortInfo[] = Object.entries(mod.ports).map(([name, p]) => {
    if (p.direction !== 'output') addInputs(p.bits)
    return { name, direction: p.direction, width: p.bits.length, isClock: false }
  })
  function addInputs(bits: Bit[]) {
    bits.forEach((b) => typeof b === 'number' && inputNets.add(b))
  }
  // Clock detection: input bit reaching a FF C pin directly or via NOT/BUF.
  const driverOf = new Map<BitId, YosysCell>()
  for (const c of comb) {
    const y = out(c, 'Y')
    if (typeof y === 'number') driverOf.set(y, c)
  }
  const clockNets = new Set<BitId>()
  for (const ff of ffs) {
    let b = out(ff, 'C')
    for (let hops = 0; typeof b === 'number' && hops < 8; hops++) {
      if (inputNets.has(b)) {
        clockNets.add(b)
        break
      }
      const d = driverOf.get(b)
      if (!d || (d.type !== '$_NOT_' && d.type !== '$_BUF_')) break
      b = out(d, 'A')
    }
  }
  for (const p of ports)
    p.isClock = mod.ports[p.name].bits.some((b) => typeof b === 'number' && clockNets.has(b))

  const evalComb = (c: YosysCell): Logic => {
    switch (c.type) {
      case '$_BUF_':
        return pin(c, 'A')
      case '$_NOT_':
        return not(pin(c, 'A'))
      case '$_AND_':
        return and(pin(c, 'A'), pin(c, 'B'))
      case '$_OR_':
        return or(pin(c, 'A'), pin(c, 'B'))
      case '$_XOR_':
        return xor(pin(c, 'A'), pin(c, 'B'))
      case '$_MUX_':
        return mux(pin(c, 'A'), pin(c, 'B'), pin(c, 'S'))
      default:
        return 'x'
    }
  }

  const lastC = new Map<YosysCell, Logic>()

  /** Settle combinational logic, then apply FF edges / async resets; repeat until stable. */
  const settle = () => {
    for (let outer = 0; outer < 32; outer++) {
      let changed = true
      let iter = 0
      while (changed && iter++ < MAX_ITER) {
        changed = false
        for (const c of comb) {
          const y = out(c, 'Y')
          if (typeof y !== 'number') continue
          const nv = evalComb(c)
          if (v.get(y) !== nv) {
            v.set(y, nv)
            changed = true
          }
        }
      }
      if (changed)
        for (const c of comb) if (typeof out(c, 'Y') === 'number') v.set(out(c, 'Y') as number, 'x')

      // Sequential: sample all D's first (non-blocking), then update Q's.
      const updates: [BitId, Logic][] = []
      for (const ff of ffs) {
        const q = out(ff, 'Q')
        if (typeof q !== 'number') continue
        const c = pin(ff, 'C')
        const prev = lastC.get(ff)
        lastC.set(ff, c)
        const r = ff.type === '$_DFF_P_' ? 0 : pin(ff, 'R')
        if (r === 1) updates.push([q, ff.type === '$_DFF_PP1_' ? 1 : 0])
        else if (prev === 0 && c === 1) updates.push([q, pin(ff, 'D')])
      }
      let ffChanged = false
      for (const [q, nv] of updates)
        if (v.get(q) !== nv) {
          v.set(q, nv)
          ffChanged = true
        }
      if (!ffChanged) return
    }
  }

  let cycle = 0

  const reset = () => {
    v.clear()
    for (const n of nets) v.set(n, 'x')
    for (const n of inputNets) v.set(n, 0)
    for (const ff of ffs) {
      const q = out(ff, 'Q')
      if (typeof q === 'number') v.set(q, init.get(q) ?? 0)
      lastC.delete(ff)
    }
    settle()
    for (const ff of ffs) lastC.set(ff, pin(ff, 'C'))
    cycle = 0
  }

  const portValues = (dir?: 'output') => {
    const r: Record<string, Logic[]> = {}
    for (const [name, p] of Object.entries(mod.ports))
      if (!dir || p.direction === dir) r[name] = p.bits.map((b) => get(b))
    return r
  }

  const setNets = (bits: Bit[], vals: Logic[]) =>
    bits.forEach((b, i) => typeof b === 'number' && v.set(b, vals[i]))

  reset()

  return {
    top,
    ports,
    get cycle() {
      return cycle
    },
    setInput(name, value) {
      const p = mod.ports[name]
      if (!p || p.direction === 'output') throw new Error(`${name} is not an input port`)
      setNets(p.bits, toBits(value, p.bits.length))
      settle()
    },
    step() {
      const clocks = ports.filter((p) => p.isClock)
      for (const level of [1, 0] as const) {
        for (const p of clocks) setNets(mod.ports[p.name].bits, toBits(level ? 2 ** p.width - 1 : 0, p.width))
        settle()
      }
      cycle++
    },
    reset,
    getWireValues: () => new Map(v),
    getPortValues: () => portValues(),
    getOutputs: () => portValues('output'),
  }
}
