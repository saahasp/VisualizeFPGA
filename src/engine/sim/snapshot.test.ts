// Phase 8: Simulator.snapshot()/restore() on both simulators, every example plus the stress designs.
import { beforeAll, describe, expect, it } from 'vitest'
import cpu8Source from '../../../tests/stress/cpu8.sv?raw'
import mult16Source from '../../../tests/stress/mult16.sv?raw'
import { EXAMPLES } from '../../shared/examples.ts'
import type { Logic, PlacedDesign, SimSnapshot, Simulator, YosysNetlist } from '../../shared/types.ts'
import { createTraceRecorder } from '../trace/index.ts'
import { pnrCore } from '../pnr/pnrCore.ts'
import { synthCore } from '../synth/synthCore.ts'
import { createIce40Simulator, createSimulator } from './index.ts'
import { rng } from './lockstep.testutil.ts'

interface Design {
  name: string
  fixture: YosysNetlist
  placed: PlacedDesign
}

const STRESS: Record<string, string> = { cpu8: cpu8Source, mult16: mult16Source }
const designs = new Map<string, Design>(EXAMPLES.map((e) => [e.name, e]))

beforeAll(async () => {
  for (const [name, source] of Object.entries(STRESS)) {
    const [synth, pnr] = await Promise.all([synthCore(source, name), pnrCore(source, name)])
    if (!synth.ok) throw new Error(JSON.stringify(synth.errors))
    if (!pnr.ok) throw new Error(JSON.stringify(pnr.errors))
    designs.set(name, { name, fixture: synth.netlist, placed: pnr.design })
  }
}, 120_000)

type Action = { kind: 'reset' } | { kind: 'step' } | { kind: 'set'; port: string; value: number | Logic[] }

/** Seeded random actions (as assertLockstep). `withX` also drives some inputs to 'x' (gate sim only). */
function randomActions(sim: Simulator, seed: number, count: number, withX = false): Action[] {
  const inputs = sim.ports.filter((p) => p.direction === 'input' && !p.isClock)
  const rand = rng(seed)
  const out: Action[] = []
  for (let i = 0; i < count; i++) {
    const r = rand()
    if (r < 0.02) out.push({ kind: 'reset' })
    else if (r < 0.45 || inputs.length === 0) out.push({ kind: 'step' })
    else {
      const p = inputs[Math.floor(rand() * inputs.length)]
      const value: number | Logic[] =
        withX && rand() < 0.2
          ? Array.from({ length: p.width }, () => (rand() < 0.5 ? 'x' : rand() < 0.5 ? 1 : 0))
          : Math.floor(rand() * 2 ** p.width)
      out.push({ kind: 'set', port: p.name, value })
    }
  }
  return out
}

function apply(sim: Simulator, a: Action): void {
  if (a.kind === 'reset') sim.reset()
  else if (a.kind === 'step') sim.step()
  else sim.setInput(a.port, a.value)
}

/** Everything a getter returns, in a form toEqual can compare. */
const observe = (sim: Simulator) => ({
  cycle: sim.cycle,
  outputs: sim.getOutputs(),
  ports: sim.getPortValues(),
  wires: [...sim.getWireValues()],
})

/**
 * Run `actions`, snapshotting and observing after each (index 0 = before any action). Then restore
 * random snapshots and replay the following actions: every getter must match the original run.
 */
function checkRestoreReplay(sim: Simulator, actions: Action[], seed: number, label: string) {
  const snaps: SimSnapshot[] = [sim.snapshot!()]
  const seen = [observe(sim)]
  for (const a of actions) {
    apply(sim, a)
    snaps.push(sim.snapshot!())
    seen.push(observe(sim))
  }
  const rand = rng(seed)
  for (let trial = 0; trial < 8; trial++) {
    const k = Math.floor(rand() * snaps.length)
    sim.restore!(snaps[k])
    expect(snaps[k].cycle).toBe(seen[k].cycle)
    expect(observe(sim), `${label}: restore #${k}`).toEqual(seen[k])
    const end = Math.min(actions.length, k + 40)
    for (let i = k; i < end; i++) {
      apply(sim, actions[i])
      expect(observe(sim), `${label}: replay #${i + 1} after restore #${k}`).toEqual(seen[i + 1])
    }
  }
  return seen
}

const NAMES = [...EXAMPLES.map((e) => e.name), ...Object.keys(STRESS)]

describe('Simulator snapshot/restore', () => {
  NAMES.forEach((name, i) => {
    it(`${name}: restore + replay matches the original run (gate and iCE40, in lockstep)`, () => {
      const d = designs.get(name)!
      const gate = createSimulator(d.fixture, d.name)
      const ice = createIce40Simulator(d.placed)
      const actions = randomActions(gate, 7000 + i, 200)
      const g = checkRestoreReplay(gate, actions, 100 + i, 'gate')
      const c = checkRestoreReplay(ice, actions, 200 + i, 'ice40')
      // Lockstep: both simulators produced the same outputs after every action.
      expect(c.map((s) => [s.cycle, s.outputs])).toEqual(g.map((s) => [s.cycle, s.outputs]))
      // Lockstep after restore too: jump both to the same point and continue together.
      const k = Math.floor(actions.length / 2)
      gate.reset()
      ice.reset()
      for (const a of actions.slice(0, k)) [gate, ice].forEach((s) => apply(s, a))
      const [s1, s2] = [gate.snapshot!(), ice.snapshot!()]
      for (const a of actions.slice(k)) [gate, ice].forEach((s) => apply(s, a))
      gate.restore!(s1)
      ice.restore!(s2)
      for (const a of actions.slice(k)) {
        apply(gate, a)
        apply(ice, a)
        expect(ice.getOutputs()).toEqual(gate.getOutputs())
      }
    })

    it(`${name}: restore + replay with 'x' inputs (gate level)`, () => {
      const d = designs.get(name)!
      const gate = createSimulator(d.fixture, d.name)
      checkRestoreReplay(gate, randomActions(gate, 9000 + i, 150, true), 300 + i, 'gate+x')
    })
  })

  Object.keys(STRESS).forEach((name, i) => {
    it(`${name}: recorder rewind + continue gives the same trace as a fresh run`, () => {
      const d = designs.get(name)!
      const record = (actions: Action[]) => {
        const sim = createSimulator(d.fixture, name)
        const rec = createTraceRecorder(sim, d.fixture, name)
        rec.sample()
        for (const a of actions) {
          apply(sim, a)
          rec.sample()
        }
        return { sim, rec }
      }
      const probe = createSimulator(d.fixture, name)
      const first = randomActions(probe, 4000 + i, 150)
      const more = randomActions(probe, 5000 + i, 80)
      const { sim, rec } = record(first)
      sim.restore!(rec.snapshotAt!(60)!)
      rec.truncate!(60)
      for (const a of more) {
        apply(sim, a)
        rec.sample()
      }
      const fresh = record([...first.slice(0, 60), ...more])
      expect(rec.trace.samples).toEqual(fresh.rec.trace.samples)
      expect(rec.toVcd()).toBe(fresh.rec.toVcd())
    })
  })

  it('cpu8: 10,000 steps with a snapshot each step (cost report)', () => {
    const d = designs.get('cpu8')!
    const sim = createSimulator(d.fixture, 'cpu8')
    const measure = (snap: boolean) => {
      sim.reset()
      const snaps: SimSnapshot[] = []
      const t0 = performance.now()
      for (let i = 0; i < 10_000; i++) {
        sim.step()
        if (snap) snaps.push(sim.snapshot!())
      }
      return { ms: performance.now() - t0, snaps }
    }
    measure(true) // warm-up
    const g = globalThis as unknown as { gc?: () => void; process: { memoryUsage(): { heapUsed: number } } }
    if (g.gc) {
      g.gc()
      const h0 = g.process.memoryUsage().heapUsed
      const keep = measure(true).snaps
      g.gc()
      console.log(
        `HEAP per snapshot: ${((g.process.memoryUsage().heapUsed - h0) / keep.length).toFixed(1)} B`,
      )
    }
    const plain = measure(false)
    const withSnaps = measure(true)
    const payload = (withSnaps.snaps[0] as unknown as { state: Uint8Array }).state.byteLength
    const restoreT0 = performance.now()
    for (let i = 0; i < 10_000; i += 10) sim.restore!(withSnaps.snaps[i])
    const restoreMs = (performance.now() - restoreT0) / 1000
    console.log(
      `cpu8 10k steps: ${plain.ms.toFixed(1)} ms plain, ${withSnaps.ms.toFixed(1)} ms with snapshots; ` +
        `${payload} state bytes per snapshot; restore ${restoreMs.toFixed(3)} ms`,
    )
    expect(withSnaps.snaps.at(-1)!.cycle).toBe(10_000)
    expect(payload).toBeLessThan(256)
  })

  it('throws for a snapshot from another simulator instance (even of the same design)', () => {
    const ex = EXAMPLES.find((e) => e.name === 'counter4')!
    const a = createSimulator(ex.fixture, ex.name)
    const b = createSimulator(ex.fixture, ex.name)
    const ice = createIce40Simulator(ex.placed)
    a.step()
    const s = a.snapshot!()
    expect(() => b.restore!(s)).toThrow(/not taken from this simulator/)
    expect(() => ice.restore!(s)).toThrow(/not taken from this simulator/)
    expect(() => a.restore!(ice.snapshot!())).toThrow(/not taken from this simulator/)
    expect(() => a.restore!({ cycle: 1 })).toThrow(/not taken from this simulator/)
    expect(b.cycle).toBe(0) // the failed restore changed nothing
  })

  it('snapshots are immutable and independent of later simulation', () => {
    const ex = EXAMPLES.find((e) => e.name === 'counter4')!
    const sim = createSimulator(ex.fixture, ex.name)
    sim.step()
    sim.step()
    const s = sim.snapshot!()
    expect(Object.isFrozen(s)).toBe(true)
    const before = observe(sim)
    for (let i = 0; i < 5; i++) sim.step()
    sim.setInput('rst', 1)
    sim.restore!(s)
    expect(observe(sim)).toEqual(before)
    expect(sim.cycle).toBe(2)
  })

  it('keeps state held in a combinational loop (gate-level SR latch)', () => {
    // q = ~(r | qn), qn = ~(s | q): a NOR latch built from gates; its state is not a flip-flop.
    const cell = (type: string, conns: Record<string, number[]>) => ({
      hide_name: 0 as const,
      type,
      parameters: {},
      attributes: {},
      port_directions: {},
      connections: conns,
    })
    const netlist = {
      modules: {
        latch: {
          attributes: {},
          ports: {
            s: { direction: 'input', bits: [2] },
            r: { direction: 'input', bits: [3] },
            q: { direction: 'output', bits: [4] },
          },
          cells: {
            o1: cell('$_OR_', { A: [3], B: [5], Y: [6] }),
            n1: cell('$_NOT_', { A: [6], Y: [4] }),
            o2: cell('$_OR_', { A: [2], B: [4], Y: [7] }),
            n2: cell('$_NOT_', { A: [7], Y: [5] }),
          },
          netnames: {},
        },
      },
    } as unknown as YosysNetlist
    const sim = createSimulator(netlist, 'latch')
    sim.setInput('s', 1)
    sim.setInput('s', 0)
    expect(sim.getOutputs().q).toEqual([1])
    const set = sim.snapshot!()
    sim.setInput('r', 1)
    sim.setInput('r', 0)
    expect(sim.getOutputs().q).toEqual([0])
    sim.restore!(set)
    expect(sim.getOutputs().q).toEqual([1])
  })
})
