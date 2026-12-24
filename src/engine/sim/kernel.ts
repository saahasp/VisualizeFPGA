// Event-driven simulation kernel shared by the gate-level and the iCE40 simulators.
// A design is lowered to single-output combinational nodes and flip-flops over integer "slots";
// KernelSimulator then implements the Simulator contract (SPEC.md "Simulation semantics") on top.
import type {
  Bit,
  BitId,
  Logic,
  PortDirection,
  PortInfo,
  SimSnapshot,
  Simulator,
} from '../../shared/types.ts'

// Internal value encoding.
export const V0 = 0
export const V1 = 1
export const VX = 2
export type V = 0 | 1 | 2

// Slots 0..2 are the constants 0, 1, x; nets start at FIRST_NET.
export const C0 = 0
export const C1 = 1
export const CX = 2
const FIRST_NET = 3

/** Max evaluations of one combinational node within one settle before its output is forced to 'x'. */
const COMB_EVAL_CAP = 1000
/** Max rounds of "settle comb logic, then clock flip-flops" within one settle. */
const FF_ROUND_CAP = 1000

export const toLogic = (v: V): Logic => (v === VX ? 'x' : v)

export function and(a: V, b: V): V {
  return a === V0 || b === V0 ? V0 : a === V1 && b === V1 ? V1 : VX
}
export function or(a: V, b: V): V {
  return a === V1 || b === V1 ? V1 : a === V0 && b === V0 ? V0 : VX
}
export function xor(a: V, b: V): V {
  return a === VX || b === VX ? VX : ((a ^ b) as V)
}
export function not(a: V): V {
  return a === VX ? VX : ((1 - a) as V)
}
export function mux(a: V, b: V, s: V): V {
  if (s === V0) return a
  if (s === V1) return b
  return a === b ? a : VX
}

/** Maps netlist BitIds (and constants) to slots; can also allocate unnamed internal slots. */
export class NetSpace {
  private readonly slotOf = new Map<BitId, number>()
  /** BitId of every slot from FIRST_NET on; -1 for internal slots. */
  private readonly ids: BitId[] = []

  slot(bit: Bit): number {
    if (bit === '0') return C0
    if (bit === '1') return C1
    if (typeof bit !== 'number') return CX // 'x', 'z'
    let s = this.slotOf.get(bit)
    if (s === undefined) {
      s = FIRST_NET + this.ids.length
      this.slotOf.set(bit, s)
      this.ids.push(bit)
    }
    return s
  }

  /** A slot that is not a netlist net (not reported by getWireValues). */
  internal(): number {
    this.ids.push(-1)
    return FIRST_NET + this.ids.length - 1
  }

  get size(): number {
    return FIRST_NET + this.ids.length
  }

  /** [BitId, slot] for every named net. */
  nets(): [BitId, number][] {
    const out: [BitId, number][] = []
    this.ids.forEach((id, i) => id >= 0 && out.push([id, FIRST_NET + i]))
    return out
  }
}

export interface CombNode {
  /** Slots this node reads (for scheduling). */
  ins: number[]
  out: number
  fn: (v: Uint8Array) => V
  /** For clock detection: the input slot this node passes through (possibly inverted), else undefined. */
  through?: number
}

export interface FlipFlopSpec {
  /** Clock slot; the FF triggers on its rising edge (falling if negClk). */
  c: number
  negClk?: boolean
  d: number
  q: number
  /** Clock enable slot (default: always enabled). Gates the synchronous reset too. */
  en?: number
  /** Synchronous set/reset slot: at an enabled edge, 1 => Q = rv instead of D. */
  srSync?: number
  /** Asynchronous set/reset slot: level-sensitive, 1 => Q = rv. */
  srAsync?: number
  /** Value forced by srSync/srAsync. */
  rv: V
  /** Power-up value. */
  init: V
}

/**
 * Phase 8 snapshot. Compact form: the value of every state slot (inputs, then flip-flop outputs), one
 * byte each; everything else is a function of those and is re-settled on restore. Designs with
 * combinational cycles (which can hold state, e.g. a gate-level latch) store every slot instead.
 */
class KernelSnapshot implements SimSnapshot {
  readonly owner: KernelSimulator
  readonly cycle: number
  readonly state: Uint8Array
  readonly full: boolean
  constructor(owner: KernelSimulator, cycle: number, state: Uint8Array, full: boolean) {
    this.owner = owner
    this.cycle = cycle
    this.state = state
    this.full = full
    Object.freeze(this)
  }
}

/** True if the combinational graph has a cycle (iterative DFS, safe for deep netlists). */
function hasCombCycle(comb: readonly CombNode[], fanout: readonly number[][]): boolean {
  const color = new Uint8Array(comb.length) // 0 = new, 1 = on stack, 2 = done
  const stack: [node: number, next: number][] = []
  for (let start = 0; start < comb.length; start++) {
    if (color[start]) continue
    color[start] = 1
    stack.push([start, 0])
    while (stack.length > 0) {
      const top = stack[stack.length - 1]
      const succ = fanout[comb[top[0]].out]
      if (top[1] < succ.length) {
        const n = succ[top[1]++]
        if (color[n] === 1) return true
        if (color[n] === 0) {
          color[n] = 1
          stack.push([n, 0])
        }
      } else {
        color[top[0]] = 2
        stack.pop()
      }
    }
  }
  return false
}

export interface PortSpec {
  name: string
  direction: PortDirection
  slots: number[]
}

export class KernelSimulator implements Simulator {
  readonly top: string
  readonly ports: readonly PortInfo[]
  cycle = 0

  private readonly val: Uint8Array
  private readonly comb: CombNode[]
  private readonly ffs: Required<FlipFlopSpec>[]
  private readonly combFanout: number[][]
  /** Per slot: FFs to re-check when it changes (clock and async SR; D/EN/sync SR are sampled). */
  private readonly ffFanout: number[][]
  private readonly portSpecs: PortSpec[]
  private readonly inputSlots = new Map<string, number[]>()
  /** Input slots that reach a flip-flop clock; step() pulses exactly these. */
  private readonly clockSlots: number[]
  readonly unclockedFlops: number
  private readonly wires: [BitId, number][]

  // Work state.
  private readonly queue: number[] = []
  private readonly queued: Uint8Array
  private readonly evalCount: Uint32Array
  private readonly ffDirty: Uint8Array
  private readonly ffDirtyList: number[] = []
  /** Effective (polarity-corrected) clock value each FF last saw, for edge detection. */
  private readonly lastC: Uint8Array
  /** Slots saved by a compact snapshot: every input bit, then every flip-flop output. */
  private readonly stateSlots: Uint32Array
  /** Combinational cycles can hold state, so snapshots store every slot (see KernelSnapshot). */
  private readonly fullSnapshots: boolean

  constructor(top: string, space: NetSpace, comb: CombNode[], ffs: FlipFlopSpec[], ports: PortSpec[]) {
    this.top = top
    this.comb = comb
    this.ffs = ffs.map((f) => ({ negClk: false, en: C1, srSync: C0, srAsync: C0, ...f }))
    this.portSpecs = ports
    this.wires = space.nets()
    const n = space.size
    this.val = new Uint8Array(n)
    this.combFanout = Array.from({ length: n }, () => [])
    this.ffFanout = Array.from({ length: n }, () => [])
    comb.forEach((node, i) => {
      for (const s of new Set(node.ins)) this.combFanout[s].push(i)
    })
    this.ffs.forEach((ff, i) => {
      for (const s of new Set([ff.c, ff.srAsync])) this.ffFanout[s].push(i)
    })
    this.queued = new Uint8Array(comb.length)
    this.evalCount = new Uint32Array(comb.length)
    this.ffDirty = new Uint8Array(this.ffs.length)
    this.lastC = new Uint8Array(this.ffs.length)

    this.fullSnapshots = hasCombCycle(comb, this.combFanout)
    const stateSlots = new Set<number>()
    for (const p of ports) if (p.direction === 'input') for (const sl of p.slots) stateSlots.add(sl)
    for (const ff of this.ffs) stateSlots.add(ff.q)
    this.stateSlots = Uint32Array.from([...stateSlots].filter((sl) => sl >= FIRST_NET))

    const inputSlotSet = new Set<number>()
    for (const p of ports) if (p.direction === 'input') for (const sl of p.slots) inputSlotSet.add(sl)
    const { clockSlots, unclocked } = this.findClockSlots(inputSlotSet)
    this.unclockedFlops = unclocked
    this.clockSlots = [...clockSlots]
    this.ports = ports.map(({ name, direction, slots }) => {
      const isInput = direction === 'input'
      if (isInput) this.inputSlots.set(name, slots)
      const clockBits = isInput ? slots.flatMap((s, i) => (clockSlots.has(s) ? [i] : [])) : []
      return { name, direction, width: slots.length, isClock: clockBits.length > 0, clockBits }
    })
    this.reset()
  }

  /**
   * Input slots that reach a FF clock directly or through pass-through nodes (buffers, inverters), and
   * the number of FFs whose clock reaches neither an input nor a constant (e.g. a gated clock).
   */
  private findClockSlots(inputs: ReadonlySet<number>): { clockSlots: Set<number>; unclocked: number } {
    const driverOf = new Map<number, CombNode>()
    for (const c of this.comb) driverOf.set(c.out, c)
    /** Root of a slot's pass-through chain (memoized). */
    const rootOf = new Map<number, number>()
    const clockSlots = new Set<number>()
    let unclocked = 0
    for (const ff of this.ffs) {
      const chain: number[] = []
      let s = ff.c
      let root = rootOf.get(s)
      while (root === undefined) {
        chain.push(s)
        const next = inputs.has(s) ? undefined : driverOf.get(s)?.through
        if (next === undefined || chain.includes(next)) root = s
        else root = rootOf.get((s = next))
      }
      for (const c of chain) rootOf.set(c, root)
      if (inputs.has(root)) clockSlots.add(root)
      else if (root >= FIRST_NET) unclocked++
    }
    return { clockSlots, unclocked }
  }

  // ---------------------------------------------------------------- evaluation

  /** Set a slot and schedule everything that reads it. */
  private write(slot: number, value: V): void {
    if (slot < FIRST_NET || this.val[slot] === value) return
    this.val[slot] = value
    for (const ci of this.combFanout[slot]) {
      if (!this.queued[ci]) {
        this.queued[ci] = 1
        this.queue.push(ci)
      }
    }
    for (const fi of this.ffFanout[slot]) {
      if (!this.ffDirty[fi]) {
        this.ffDirty[fi] = 1
        this.ffDirtyList.push(fi)
      }
    }
  }

  private settleComb(): void {
    const q = this.queue
    for (let head = 0; head < q.length; head++) {
      const ci = q[head]
      this.queued[ci] = 0
      const node = this.comb[ci]
      // Oscillating (combinational loop): force 'x', which is a fixed point of pessimistic logic.
      this.write(node.out, ++this.evalCount[ci] > COMB_EVAL_CAP ? VX : node.fn(this.val))
    }
    q.length = 0
  }

  private clockOf(ff: Required<FlipFlopSpec>): V {
    const c = this.val[ff.c] as V
    return ff.negClk ? not(c) : c
  }

  /** Next Q of a flip-flop given the effective clock value it saw last. */
  private nextQ(ff: Required<FlipFlopSpec>, prevC: V): V {
    const v = this.val as unknown as V[]
    const c = this.clockOf(ff)
    const cur = v[ff.q]
    const ra = v[ff.srAsync]
    if (ra === V1) return ff.rv
    let q = cur
    const edge = prevC === V0 && c === V1
    const maybeEdge = (prevC === V0 && c === VX) || (prevC === VX && c === V1)
    if (edge || maybeEdge) {
      const ss = v[ff.srSync]
      const sampled = ss === V1 ? ff.rv : ss === V0 ? v[ff.d] : v[ff.d] === ff.rv ? ff.rv : VX
      const en = v[ff.en]
      const cand = en === V1 ? sampled : en === V0 ? cur : sampled === cur ? cur : VX
      q = edge ? cand : cand === cur ? cur : VX
    }
    if (ra === VX && q !== ff.rv) q = VX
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
        this.lastC[fi] = this.clockOf(ff)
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
      for (const s of this.clockSlots) this.write(s, level)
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
    this.resettle()
    this.cycle = 0
  }

  /**
   * Recompute every combinational slot from the current inputs and flip-flop outputs (all other slots
   * must be x). No clock edges: each FF starts from its current clock level; async SR still applies.
   */
  private resettle(): void {
    this.queue.length = 0
    this.comb.forEach((_, i) => {
      this.queued[i] = 1
      this.queue.push(i)
    })
    this.evalCount.fill(0)
    this.settleComb()
    // No edges at power-up: each FF starts from its current clock level. Async SR still applies.
    this.ffDirtyList.length = 0
    this.ffs.forEach((ff, i) => {
      this.lastC[i] = this.clockOf(ff)
      this.ffDirty[i] = 1
      this.ffDirtyList.push(i)
    })
    this.settle()
  }

  snapshot(): SimSnapshot {
    if (this.fullSnapshots) return new KernelSnapshot(this, this.cycle, this.val.slice(), true)
    const state = new Uint8Array(this.stateSlots.length)
    for (let i = 0; i < state.length; i++) state[i] = this.val[this.stateSlots[i]]
    return new KernelSnapshot(this, this.cycle, state, false)
  }

  restore(s: SimSnapshot): void {
    if (!(s instanceof KernelSnapshot) || s.owner !== this) {
      throw new Error(`restore: snapshot was not taken from this simulator (${this.top})`)
    }
    if (s.full) {
      // Every slot was stable when the snapshot was taken, and lastC equals each FF's clock after any
      // settle, so copying the values is exact.
      this.val.set(s.state)
      this.queue.length = 0
      this.queued.fill(0)
      this.ffDirtyList.length = 0
      this.ffDirty.fill(0)
      this.ffs.forEach((ff, i) => (this.lastC[i] = this.clockOf(ff)))
    } else {
      this.val.fill(VX)
      this.val[C0] = V0
      this.val[C1] = V1
      for (let i = 0; i < s.state.length; i++) this.val[this.stateSlots[i]] = s.state[i]
      this.resettle()
    }
    this.cycle = s.cycle
  }

  getWireValues(): ReadonlyMap<BitId, Logic> {
    const m = new Map<BitId, Logic>()
    for (const [id, s] of this.wires) m.set(id, toLogic(this.val[s] as V))
    return m
  }

  private portValues(filter: (dir: PortDirection) => boolean): Record<string, Logic[]> {
    const out: Record<string, Logic[]> = {}
    for (const p of this.portSpecs) {
      if (filter(p.direction)) out[p.name] = p.slots.map((s) => toLogic(this.val[s] as V))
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
