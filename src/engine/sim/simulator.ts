// Event-driven gate-level simulator over a flattened Yosys netlist. See SPEC.md "Simulation semantics".
import type {
  Bit,
  BitId,
  CreateSimulatorFn,
  Logic,
  PortInfo,
  Simulator,
  YosysCell,
  YosysModule,
  YosysNetlist,
} from '../../shared/types.ts'
import { isAllowedCell } from '../../shared/yosys.ts'

// Internal value encoding.
const V0 = 0
const V1 = 1
const VX = 2
type V = 0 | 1 | 2

// Slots 0..2 of the value array are constants 0, 1, x; nets start at FIRST_NET.
const C0 = 0
const C1 = 1
const CX = 2
const FIRST_NET = 3

/** Max evaluations of one combinational cell within one settle before its output is forced to 'x'. */
const COMB_EVAL_CAP = 1000
/** Max rounds of "settle comb logic, then clock flip-flops" within one settle. */
const FF_ROUND_CAP = 1000

const Op = { BUF: 0, NOT: 1, AND: 2, OR: 3, XOR: 4, MUX: 5 } as const
type Op = (typeof Op)[keyof typeof Op]

interface CombCell {
  op: Op
  a: number
  b: number
  s: number
  y: number
}

interface FlipFlop {
  c: number
  d: number
  q: number
  /** Async reset/set slot, or -1. */
  r: number
  /** Value forced while R = 1. */
  rv: V
  /** Power-up value. */
  init: V
}

function and(a: V, b: V): V {
  return a === V0 || b === V0 ? V0 : a === V1 && b === V1 ? V1 : VX
}
function or(a: V, b: V): V {
  return a === V1 || b === V1 ? V1 : a === V0 && b === V0 ? V0 : VX
}
function xor(a: V, b: V): V {
  return a === VX || b === VX ? VX : ((a ^ b) as V)
}
function mux(a: V, b: V, s: V): V {
  if (s === V0) return a
  if (s === V1) return b
  return a === b ? a : VX
}

const toLogic = (v: V): Logic => (v === VX ? 'x' : v)

class GateSimulator implements Simulator {
  readonly top: string
  readonly ports: readonly PortInfo[]
  cycle = 0

  private readonly mod: YosysModule
  private readonly slotOf = new Map<BitId, number>()
  private readonly netIds: BitId[] = []
  private readonly val: Uint8Array
  private readonly comb: CombCell[] = []
  private readonly ffs: FlipFlop[] = []
  /** Per slot: indices of comb cells / flip-flops reading it (FFs only via C or R). */
  private readonly combFanout: number[][]
  private readonly ffFanout: number[][]
  private readonly inputSlots = new Map<string, number[]>()
  private readonly clockPorts: string[] = []

  // Work state.
  private readonly queue: number[] = []
  private readonly queued: Uint8Array
  private readonly evalCount: Uint32Array
  private readonly ffDirty: Uint8Array
  private readonly ffDirtyList: number[] = []
  /** Clock value each FF last saw, for edge detection. */
  private readonly lastC: Uint8Array

  constructor(netlist: YosysNetlist, top: string) {
    const mod = netlist.modules?.[top]
    if (!mod) throw new Error(`Module "${top}" not found in netlist`)
    this.mod = mod
    this.top = top

    for (const port of Object.values(mod.ports)) port.bits.forEach((b) => this.slot(b))
    for (const nn of Object.values(mod.netnames)) nn.bits.forEach((b) => this.slot(b))
    const cells = Object.entries(mod.cells)
    for (const [name, cell] of cells) {
      if (!isAllowedCell(cell.type)) {
        throw new Error(`Unsupported cell type ${cell.type} (cell "${name}"); cannot simulate`)
      }
      for (const bits of Object.values(cell.connections)) bits.forEach((b) => this.slot(b))
    }

    const n = FIRST_NET + this.netIds.length
    this.val = new Uint8Array(n)
    this.combFanout = Array.from({ length: n }, () => [])
    this.ffFanout = Array.from({ length: n }, () => [])

    const init = this.initValues()
    for (const [name, cell] of cells) this.addCell(name, cell, init)
    this.queued = new Uint8Array(this.comb.length)
    this.evalCount = new Uint32Array(this.comb.length)
    this.ffDirty = new Uint8Array(this.ffs.length)
    this.lastC = new Uint8Array(this.ffs.length)

    // Ports, clock detection.
    const clockSlots = this.findClockSlots()
    const ports: PortInfo[] = []
    for (const [name, port] of Object.entries(mod.ports)) {
      const slots = port.bits.map((b) => this.slot(b))
      const isInput = port.direction === 'input'
      if (isInput) this.inputSlots.set(name, slots)
      const isClock = isInput && slots.some((s) => clockSlots.has(s))
      if (isClock) this.clockPorts.push(name)
      ports.push({ name, direction: port.direction, width: port.bits.length, isClock })
    }
    this.ports = ports
    this.reset()
  }

  // ---------------------------------------------------------------- construction

  private slot(bit: Bit): number {
    if (bit === '0') return C0
    if (bit === '1') return C1
    if (typeof bit !== 'number') return CX // 'x', 'z'
    let s = this.slotOf.get(bit)
    if (s === undefined) {
      s = FIRST_NET + this.netIds.length
      this.slotOf.set(bit, s)
      this.netIds.push(bit)
    }
    return s
  }

  /** Power-up values from `init` attributes on netnames (binary string, MSB first). */
  private initValues(): Map<number, V> {
    const init = new Map<number, V>()
    for (const nn of Object.values(this.mod.netnames)) {
      const str = nn.attributes?.init
      if (typeof str !== 'string') continue
      nn.bits.forEach((b, i) => {
        const ch = str[str.length - 1 - i]
        if (typeof b === 'number' && (ch === '0' || ch === '1')) init.set(this.slot(b), ch === '1' ? V1 : V0)
      })
    }
    return init
  }

  private pin(name: string, cell: YosysCell, pin: string): number {
    const bits = cell.connections[pin]
    if (!bits || bits.length !== 1) {
      throw new Error(`Cell "${name}" (${cell.type}): pin ${pin} must be exactly 1 bit`)
    }
    return this.slot(bits[0])
  }

  private addCell(name: string, cell: YosysCell, init: Map<number, V>): void {
    const p = (pin: string) => this.pin(name, cell, pin)
    switch (cell.type) {
      case '$_DFF_P_':
      case '$_DFF_PP0_':
      case '$_DFF_PP1_': {
        const hasR = cell.type !== '$_DFF_P_'
        const ff: FlipFlop = {
          c: p('C'),
          d: p('D'),
          q: p('Q'),
          r: hasR ? p('R') : -1,
          rv: cell.type === '$_DFF_PP1_' ? V1 : V0,
          init: V0,
        }
        ff.init = init.get(ff.q) ?? V0
        const idx = this.ffs.push(ff) - 1
        this.ffFanout[ff.c].push(idx)
        if (ff.r >= 0) this.ffFanout[ff.r].push(idx)
        return
      }
      default: {
        const op = {
          $_BUF_: Op.BUF,
          $_NOT_: Op.NOT,
          $_AND_: Op.AND,
          $_OR_: Op.OR,
          $_XOR_: Op.XOR,
          $_MUX_: Op.MUX,
        }[cell.type]
        const two = op === Op.AND || op === Op.OR || op === Op.XOR || op === Op.MUX
        const c: CombCell = { op, a: p('A'), b: two ? p('B') : C0, s: op === Op.MUX ? p('S') : C0, y: p('Y') }
        const idx = this.comb.push(c) - 1
        for (const s of new Set([c.a, c.b, c.s])) this.combFanout[s].push(idx)
      }
    }
  }

  /** Slots of nets that reach a FF C pin directly or through $_NOT_/$_BUF_ chains. */
  private findClockSlots(): Set<number> {
    const driverOf = new Map<number, CombCell>()
    for (const c of this.comb) driverOf.set(c.y, c)
    const result = new Set<number>()
    for (const ff of this.ffs) {
      let s = ff.c
      const seen = new Set<number>()
      while (!seen.has(s)) {
        seen.add(s)
        result.add(s)
        const drv = driverOf.get(s)
        if (!drv || (drv.op !== Op.NOT && drv.op !== Op.BUF)) break
        s = drv.a
      }
    }
    return result
  }

  // ---------------------------------------------------------------- evaluation

  private eval(c: CombCell): V {
    const v = this.val as unknown as V[]
    switch (c.op) {
      case Op.BUF:
        return v[c.a]
      case Op.NOT:
        return v[c.a] === VX ? VX : ((1 - v[c.a]) as V)
      case Op.AND:
        return and(v[c.a], v[c.b])
      case Op.OR:
        return or(v[c.a], v[c.b])
      case Op.XOR:
        return xor(v[c.a], v[c.b])
      case Op.MUX:
        return mux(v[c.a], v[c.b], v[c.s])
    }
  }

  /** Set a net and schedule everything that reads it. */
  private write(slot: number, value: V): void {
    if (slot < FIRST_NET || this.val[slot] === value) return
    this.val[slot] = value
    for (const ci of this.combFanout[slot]) this.enqueue(ci)
    for (const fi of this.ffFanout[slot]) {
      if (!this.ffDirty[fi]) {
        this.ffDirty[fi] = 1
        this.ffDirtyList.push(fi)
      }
    }
  }

  private enqueue(ci: number): void {
    if (!this.queued[ci]) {
      this.queued[ci] = 1
      this.queue.push(ci)
    }
  }

  private settleComb(): void {
    const q = this.queue
    for (let head = 0; head < q.length; head++) {
      const ci = q[head]
      this.queued[ci] = 0
      const c = this.comb[ci]
      // Oscillating (combinational loop): force 'x', which is a fixed point of the gate functions.
      const out = ++this.evalCount[ci] > COMB_EVAL_CAP ? VX : this.eval(c)
      this.write(c.y, out)
    }
    q.length = 0
  }

  /** Next Q of a flip-flop given its previous clock value. */
  private nextQ(ff: FlipFlop, prevC: V): V {
    const v = this.val as unknown as V[]
    const c = v[ff.c]
    const cur = v[ff.q]
    const r = ff.r >= 0 ? v[ff.r] : V0
    if (r === V1) return ff.rv
    let q = cur
    if (prevC === V0 && c === V1) q = v[ff.d]
    else if ((prevC === V0 && c === VX) || (prevC === VX && c === V1)) q = v[ff.d] === cur ? cur : VX // maybe-edge
    if (r === VX && q !== ff.rv) q = VX
    return q
  }

  /** Settle comb logic, then update all triggered FFs at once (non-blocking), until stable. */
  private settle(): void {
    this.evalCount.fill(0)
    for (let round = 0; ; round++) {
      this.settleComb()
      if (this.ffDirtyList.length === 0) return
      const dirty = this.ffDirtyList.splice(0)
      const updates: [number, V][] = []
      for (const fi of dirty) {
        this.ffDirty[fi] = 0
        const ff = this.ffs[fi]
        const prevC = this.lastC[fi] as V
        this.lastC[fi] = this.val[ff.c]
        updates.push([ff.q, round < FF_ROUND_CAP ? this.nextQ(ff, prevC) : VX])
      }
      for (const [slot, value] of updates) this.write(slot, value)
    }
  }

  // ---------------------------------------------------------------- public API

  setInput(name: string, value: number | Logic[]): void {
    const slots = this.inputSlots.get(name)
    if (!slots) throw new Error(`"${name}" is not an input port of ${this.top}`)
    if (Array.isArray(value)) {
      if (value.length !== slots.length) {
        throw new Error(`Input "${name}" is ${slots.length} bits wide, got ${value.length} values`)
      }
      slots.forEach((s, i) => this.write(s, value[i] === 'x' ? VX : value[i] ? V1 : V0))
    } else {
      if (!Number.isInteger(value)) throw new Error(`Input "${name}": value must be an integer`)
      const big = BigInt(value)
      slots.forEach((s, i) => this.write(s, ((big >> BigInt(i)) & 1n) === 1n ? V1 : V0))
    }
    this.settle()
  }

  step(): void {
    for (const level of [V1, V0] as const) {
      for (const name of this.clockPorts) for (const s of this.inputSlots.get(name)!) this.write(s, level)
      this.settle()
    }
    this.cycle++
  }

  reset(): void {
    this.val.fill(VX)
    this.val[C0] = V0
    this.val[C1] = V1
    for (const slots of this.inputSlots.values()) for (const s of slots) this.val[s] = V0
    for (const ff of this.ffs) if (ff.q >= FIRST_NET) this.val[ff.q] = ff.init
    this.queue.length = 0
    this.queued.fill(0)
    this.comb.forEach((_, i) => this.enqueue(i))
    this.evalCount.fill(0)
    this.settleComb()
    // No edges at power-up: each FF starts from its current clock level. Async R still applies.
    this.ffDirtyList.length = 0
    this.ffs.forEach((ff, i) => {
      this.lastC[i] = this.val[ff.c]
      this.ffDirty[i] = 1
      this.ffDirtyList.push(i)
    })
    this.settle()
    this.cycle = 0
  }

  getWireValues(): ReadonlyMap<BitId, Logic> {
    const m = new Map<BitId, Logic>()
    this.netIds.forEach((id, i) => m.set(id, toLogic(this.val[FIRST_NET + i] as V)))
    return m
  }

  private portValues(filter: (dir: string) => boolean): Record<string, Logic[]> {
    const out: Record<string, Logic[]> = {}
    for (const [name, port] of Object.entries(this.mod.ports)) {
      if (filter(port.direction)) out[name] = port.bits.map((b) => toLogic(this.val[this.slot(b)] as V))
    }
    return out
  }

  getPortValues(): Record<string, Logic[]> {
    return this.portValues(() => true)
  }

  getOutputs(): Record<string, Logic[]> {
    return this.portValues((d) => d === 'output')
  }
}

export const createSimulator: CreateSimulatorFn = (netlist, top) => new GateSimulator(netlist, top)
