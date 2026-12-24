// Static clock analysis for the waveform (finding 3): which edge each clock input triggers, and whether a
// signal changes at the rising or the falling edge of a Step. Step runs a whole clock period before one
// sample is taken, so the trace can't show this itself; the viewer and the VCD draw it synthetically.
import type { Bit, BitId, PortInfo, TraceSignal, YosysCell, YosysModule } from '../../shared/types.ts'

type Edge = NonNullable<TraceSignal['clock']>

/** Clock polarity of a flip-flop cell type: true = falling edge. */
function negClockType(type: string): boolean {
  const generic = /^\$_[A-Z]*DFF[A-Z]*_([PN])/.exec(type)
  if (generic) return generic[1] === 'N'
  return /^SB_DFFN/.test(type)
}

const isFlipFlop = (c: YosysCell<string>) => /DFF/.test(c.type) && c.connections.C?.length === 1
const isPassThrough = (c: YosysCell<string>) => c.type === '$_NOT_' || c.type === '$_BUF_'

/** Phase ranks: 0 = doesn't change during Step, 1 = at the rising edge, 2 = at the falling edge (or later). */
type Rank = 0 | 1 | 2

export interface ClockInfo {
  /** Clock edge per clock input port. */
  clockOf: Map<string, Edge>
  /** Signals (by bit list) whose Step value appears at the falling edge. */
  fallsOn: (bits: readonly Bit[]) => boolean
}

export function analyzeClocks(mod: YosysModule<string>, ports: readonly PortInfo[]): ClockInfo {
  const driver = new Map<BitId, YosysCell<string>>()
  for (const c of Object.values(mod.cells)) {
    for (const [pin, bits] of Object.entries(c.connections)) {
      const dir = c.port_directions?.[pin] ?? (pin === 'Y' || pin === 'Q' || pin === 'O' ? 'output' : 'input')
      if (dir === 'output') for (const b of bits) if (typeof b === 'number') driver.set(b, c)
    }
  }
  // Clock input bits -> port name (PortInfo.clockBits, when the simulator provides it, narrows this).
  const clockBit = new Map<BitId, string>()
  for (const p of ports) {
    if (!p.isClock) continue
    const only = (p as PortInfo & { clockBits?: number[] }).clockBits
    mod.ports[p.name]?.bits.forEach((b, i) => {
      if (typeof b === 'number' && (!only || only.includes(i))) clockBit.set(b, p.name)
    })
  }

  /** Follow a flip-flop's C pin back through buffers/inverters. */
  const traceClock = (ff: YosysCell<string>): { bit: Bit; neg: boolean } => {
    let bit = ff.connections.C[0]
    let neg = negClockType(ff.type)
    const seen = new Set<BitId>()
    while (typeof bit === 'number' && !seen.has(bit) && !clockBit.has(bit)) {
      seen.add(bit)
      const d = driver.get(bit)
      if (!d || !isPassThrough(d)) break
      if (d.type === '$_NOT_') neg = !neg
      bit = d.connections.A[0]
    }
    return { bit, neg }
  }

  const edges = new Map<string, Set<'posedge' | 'negedge'>>()
  for (const c of Object.values(mod.cells)) {
    if (!isFlipFlop(c)) continue
    const { bit, neg } = traceClock(c)
    const port = typeof bit === 'number' ? clockBit.get(bit) : undefined
    if (port) edges.set(port, (edges.get(port) ?? new Set()).add(neg ? 'negedge' : 'posedge'))
  }
  const clockOf = new Map<string, Edge>()
  for (const p of ports) {
    if (!p.isClock) continue
    const e = edges.get(p.name)
    clockOf.set(p.name, !e ? 'unknown' : e.size > 1 ? 'both' : [...e][0])
  }

  // Rank of every bit: what it depends on during a Step. A flip-flop's Q depends only on its clock (when
  // it updates), not on D; combinational outputs take the latest of their inputs. Iterative DFS (deep
  // netlists); a combinational loop counts as 2.
  const rank = new Map<BitId, Rank>()
  const onStack = new Set<BitId>()
  /** The bits `b` waits for, or a fixed rank. */
  const depsOf = (b: BitId): Rank | Bit[] => {
    if (clockBit.has(b)) return 2
    const d = driver.get(b)
    if (!d) return 0
    if (isFlipFlop(d)) {
      const { bit, neg } = traceClock(d)
      if (typeof bit !== 'number') return 0
      if (clockBit.has(bit)) return neg ? 2 : 1
      return [bit] // derived clock: updates when its clock net changes
    }
    const ins: Bit[] = []
    for (const [pin, bits] of Object.entries(d.connections)) {
      const dir = d.port_directions?.[pin] ?? (pin === 'Y' || pin === 'Q' || pin === 'O' ? 'output' : 'input')
      if (dir !== 'output') ins.push(...bits)
    }
    return ins
  }
  const rankOf = (root: BitId): Rank => {
    const stack: { b: BitId; deps: Bit[]; i: number; acc: Rank }[] = []
    const enter = (b: BitId): Rank | null => {
      const known = rank.get(b)
      if (known !== undefined) return known
      if (onStack.has(b)) return 2
      const deps = depsOf(b)
      if (!Array.isArray(deps)) {
        rank.set(b, deps)
        return deps
      }
      onStack.add(b)
      stack.push({ b, deps, i: 0, acc: 0 })
      return null
    }
    let result = enter(root)
    while (stack.length) {
      const top = stack[stack.length - 1]
      if (result !== null) {
        if (result > top.acc) top.acc = result
        result = null
      }
      if (top.i < top.deps.length && top.acc < 2) {
        const next = top.deps[top.i++]
        result = typeof next === 'number' ? enter(next) : 0
        continue
      }
      stack.pop()
      onStack.delete(top.b)
      rank.set(top.b, top.acc)
      result = top.acc
    }
    return result ?? 0
  }

  const fallsOn = (bits: readonly Bit[]) => bits.some((b) => typeof b === 'number' && rankOf(b) === 2)
  return { clockOf, fallsOn }
}
