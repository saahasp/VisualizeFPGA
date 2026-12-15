// The decoded FSM is the real behaviour: predict every next state from the decoded transition table and
// check that the gate-level simulator lands in exactly that state.
import { describe, expect, it } from 'vitest'
import { EXAMPLES, type Example } from '../../shared/examples.ts'
import { currentStateIndex } from '../../shared/fsm.ts'
import type { Bit, BitId, FsmInfo, Logic } from '../../shared/types.ts'
import { createSimulator } from '../sim/index.ts'

type Values = ReadonlyMap<BitId, Logic>
/** Reads one analysis-netlist bit from the gate-level simulator; undefined = can't be determined. */
type Reader = (values: Values) => Logic | undefined

const constBit = (b: Bit): Logic => (b === '0' ? 0 : b === '1' ? 1 : 'x')

/**
 * Map analysis-netlist bits to gate-level values. A bit on a user-named wire (`a`, `start`) is read from
 * the gate-level net of the same name (both flows keep user names). An internal bit (e.g. the `$eq` that
 * feeds the controller) is computed from its word-level driver cell, recursively, if it's a supported
 * comparison/logic cell.
 */
function bitReaders(ex: Example) {
  const ana = ex.analysis.netlist.modules[ex.name]
  const gate = ex.fixture.modules[ex.name]
  const cache = new Map<BitId, Reader>()

  const word = (bits: Bit[], values: Values): Logic[] | undefined => {
    const out: Logic[] = []
    for (const b of bits) {
      const v = read(b)(values)
      if (v === undefined) return undefined
      out.push(v)
    }
    return out
  }
  const toInt = (w: Logic[]) =>
    w.includes('x') ? undefined : w.reduce<number>((a, b, i) => a + (b as number) * 2 ** i, 0)

  function read(bit: Bit): Reader {
    if (typeof bit !== 'number') return () => constBit(bit)
    const hit = cache.get(bit)
    if (hit) return hit
    let reader: Reader = () => undefined
    const named = Object.entries(ana.netnames).find(([, n]) => !n.hide_name && n.bits.includes(bit))
    const gateBit = named && gate.netnames[named[0]]?.bits[named[1].bits.indexOf(bit)]
    if (gateBit !== undefined) {
      reader = (values) => (typeof gateBit === 'number' ? (values.get(gateBit) ?? 'x') : constBit(gateBit))
    } else {
      const driver = Object.values(ana.cells).find(
        (c) => c.port_directions.Y === 'output' && c.connections.Y?.includes(bit),
      )
      if (driver) {
        const j = driver.connections.Y.indexOf(bit)
        const { A = [], B = [] } = driver.connections
        const cmp =
          (f: (a: number, b: number) => boolean): Reader =>
          (values) => {
            const [a, b] = [word(A, values), word(B, values)]
            if (!a || !b) return undefined
            const [x, y] = [toInt(a), toInt(b)]
            if (j > 0) return 0
            return x === undefined || y === undefined ? 'x' : f(x, y) ? 1 : 0
          }
        const ops: Record<string, Reader> = {
          $eq: cmp((a, b) => a === b),
          $ne: cmp((a, b) => a !== b),
          $lt: cmp((a, b) => a < b),
          $le: cmp((a, b) => a <= b),
          $gt: cmp((a, b) => a > b),
          $ge: cmp((a, b) => a >= b),
          $reduce_or: cmp((a) => a !== 0),
          $reduce_bool: cmp((a) => a !== 0),
          $logic_not: cmp((a) => a === 0),
        }
        if (driver.parameters.A_SIGNED?.endsWith('1') || driver.parameters.B_SIGNED?.endsWith('1')) {
          // Signed comparisons are not needed by the examples; leave them undecidable.
        } else if (driver.type in ops) reader = ops[driver.type]
      }
    }
    cache.set(bit, reader)
    return reader
  }
  return read
}

/** Next state predicted by the decoded transition table, or undefined if an input it needs is unknown. */
function predict(fsm: FsmInfo, from: number, inputs: (Logic | undefined)[]): number | undefined {
  const out = fsm.transitions.filter((t) => t.from === from)
  // Undecidable if any transition from this state constrains an unknown input.
  if (out.some((t) => t.when.some((w, k) => w !== '-' && (inputs[k] === undefined || inputs[k] === 'x')))) {
    return undefined
  }
  const matches = out.filter((t) => t.when.every((w, k) => w === '-' || String(inputs[k]) === w))
  expect(matches.length, `no transition from state ${from} for inputs ${inputs.join('')}`).toBeGreaterThan(0)
  expect(new Set(matches.map((t) => t.to)).size, 'overlapping transitions').toBe(1)
  return matches[0].to
}

function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const FSM_EXAMPLES = EXAMPLES.filter((e) => e.analysis.fsms.length > 0)

describe('decoded FSMs match gate-level simulation', () => {
  it('covers the three FSM examples', () => {
    expect(FSM_EXAMPLES.map((e) => e.name)).toEqual(['traffic_light_fsm', 'vending_machine', 'gcd'])
  })

  FSM_EXAMPLES.forEach((ex, n) => {
    it(`${ex.name}: every next state is predicted by the transition table (1000 random actions)`, () => {
      const [fsm] = ex.analysis.fsms
      const sim = createSimulator(ex.fixture, ex.name)
      const read = bitReaders(ex)
      const ctrlIn = ex.analysis.netlist.modules[ex.name].cells[fsm.cell].connections.CTRL_IN
      const readers = ctrlIn.map((b) => read(b))
      expect(readers.length).toBe(fsm.inputs.length)
      const inputs = sim.ports.filter((p) => p.direction === 'input' && !p.isClock)
      const rand = rng(7 + n)
      const state = () => currentStateIndex(fsm, ex.fixture, ex.name, sim.getWireValues())
      const taken = new Set<string>()
      let predicted = 0
      let undecidable = 0

      expect(state(), 'power-up state').toBe(fsm.resetState)
      for (let i = 0; i < 1000; i++) {
        const r = rand()
        if (r < 0.02) {
          sim.reset()
          expect(state()).toBe(fsm.resetState)
        } else if (r < 0.5) {
          const from = state()
          expect(from, `state code not in the FSM (step ${i})`).not.toBeNull()
          const values = sim.getWireValues()
          const inVals = readers.map((rd) => rd(values))
          const to = predict(fsm, from!, inVals)
          sim.step()
          if (to === undefined) {
            undecidable++
            continue
          }
          expect(state(), `step ${i}: ${from} -> ? with inputs ${inVals.join('')}`).toBe(to)
          predicted++
          taken.add(`${from}->${to}`)
        } else {
          const port = inputs[Math.floor(rand() * inputs.length)]
          // Keep rst mostly low so the machine runs.
          const value = port.name === 'rst' ? Number(rand() < 0.1) : Math.floor(rand() * 2 ** port.width)
          sim.setInput(port.name, value)
        }
      }
      expect(undecidable).toBe(0)
      expect(predicted).toBeGreaterThanOrEqual(200)
      // Every arc of the state diagram was exercised.
      const arcs = new Set(fsm.transitions.map((t) => `${t.from}->${t.to}`))
      expect([...arcs].filter((a) => !taken.has(a))).toEqual([])
    })
  })
})
