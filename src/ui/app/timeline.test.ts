import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import type { Example } from '../../shared/examples.ts'
import {
  createIce40Simulator,
  createSimulator,
  createTraceRecorder,
  hasTestbenchRunner,
  runTestbench,
  startTestbench,
} from './engine.ts'
import {
  defaultTestbench,
  describeCheck,
  describeMismatch,
  fpgaStatus,
  gateStatus,
  formatBits,
  lineStatus,
  STARTER_TESTBENCH,
  summarize,
} from './testbench.ts'
import { runTestbenchRef } from './testbenchRef.testutil.ts'
import type { Logic, Simulator } from '../../shared/types.ts'
import { MAX_SAMPLES, Timeline, type TbOutcome, type TimelineOptions } from './timeline.ts'

const byName = (n: string) => EXAMPLES.find((e) => e.name === n)!

function make(ex: Example, withIce: 'now' | 'later' | 'never' = 'now', opts: TimelineOptions = {}) {
  const sim = createSimulator(ex.fixture, ex.name)
  const rec = createTraceRecorder(sim, ex.fixture, ex.name, { maxSamples: opts.maxSamples ?? MAX_SAMPLES })
  const tl = new Timeline(sim, rec, opts)
  const ice = createIce40Simulator(ex.placed)
  if (withIce === 'now') tl.attachIce(ice)
  return { tl, sim, rec, ice }
}

const outputs = (s: { getOutputs(): Record<string, unknown> }) => JSON.stringify(s.getOutputs())

describe('engine stub', () => {
  it('reports that the runner is not available until src/engine/testbench exists', () => {
    if (hasTestbenchRunner) return
    const { sim, rec } = make(byName('and_gate'))
    expect(runTestbench('reset', sim, rec)).toEqual({
      ok: false,
      errors: [{ line: 1, message: 'Testbench runner not available yet' }],
    })
  })
})

describe('testbench runs through the timeline (every example)', () => {
  const runners = [
    ['reference', runTestbenchRef] as const,
    ...(hasTestbenchRunner ? [['engine', runTestbench] as const] : []),
  ]
  for (const [label, run] of runners)
    it(`all example testbenches pass, iCE40 agrees at every check (${label} runner)`, () => {
      let total = 0
      for (const ex of EXAMPLES) {
        for (const when of ['now', 'later'] as const) {
          const { tl, ice } = make(ex, when)
          tl.perform({ t: 'step' }) // some history first: the run replaces it
          const r = tl.runTestbench(ex.testbench, run)
          if (when === 'later') tl.attachIce(ice)
          expect(r.ok, ex.name).toBe(true)
          if (!r.ok) continue
          expect(r.failed, `${ex.name}: ${r.checks.filter((c) => !c.pass).map(describeCheck)}`).toBe(0)
          expect(tl.length).toBe(r.samples)
          expect(tl.viewing).toBeNull()
          expect(outputs(ice), ex.name).toBe(outputs(tl.sim)) // final state on both
          for (const c of r.checks) {
            expect(tl.view(c.sample)).toBe(true)
            expect(tl.sim.getPortValues()[c.port], `${ex.name} line ${c.line}`).toEqual(c.actual)
            expect(ice.getPortValues()[c.port], `${ex.name} line ${c.line} (iCE40)`).toEqual(c.actual)
            expect(tl.sim.cycle).toBe(c.cycle)
          }
          tl.live()
          if (when === 'now') total += r.checks.length
        }
      }
      expect(total).toBe(96)
    })
})

describe('time travel', () => {
  it('a broken check fails and points at the right sample/cycle (counter4)', () => {
    const { tl } = make(byName('counter4'))
    const tb =
      'reset\nset rst = 0\nstep 7\ncheck count == 4\'b0100 "wrong on purpose"\nstep\ncheck count == 8'
    const r = tl.runTestbench(tb, runTestbenchRef)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(summarize(r)).toBe('1 passed, 1 failed')
    const bad = r.checks[0]
    expect(bad).toMatchObject({ pass: false, line: 4, cycle: 7 })
    expect(describeCheck(bad)).toBe("expected 4'b0100, got 4'b0111 at cycle 7")
    expect(lineStatus(r.checks)).toEqual(
      new Map([
        [4, 'fail'],
        [6, 'pass'],
      ]),
    )
    tl.view(bad.sample)
    expect(tl.sim.cycle).toBe(7)
    expect(tl.viewing).toBe(bad.sample)
  })

  it('gcd: view the past on both sims, then continue from there (truncate)', () => {
    const ex = byName('gcd')
    const { tl, ice } = make(ex)
    const r = tl.runTestbench(ex.testbench, runTestbenchRef)
    expect(r.ok && r.failed).toBe(0)
    const n = tl.length
    const finalOut = outputs(tl.sim)
    const mid = Math.floor(n / 2)
    const cycleAt = tl.trace!.samples[mid].cycle
    tl.view(mid)
    expect(tl.sim.cycle).toBe(cycleAt)
    expect(ice.cycle).toBe(cycleAt)
    expect(outputs(ice)).toBe(outputs(tl.sim))
    // Back to live restores the final state.
    tl.live()
    expect(outputs(tl.sim)).toBe(finalOut)
    // Continue from the past: later samples are dropped.
    tl.view(mid)
    const res = tl.perform({ t: 'step' })
    expect(res.continuedFrom).toEqual({ sample: mid, cycle: cycleAt, dropped: n - 1 - mid })
    expect(tl.length).toBe(mid + 2)
    expect(tl.viewing).toBeNull()
    expect(tl.sim.cycle).toBe(cycleAt + 1)
    expect(ice.cycle).toBe(cycleAt + 1)
    expect(outputs(ice)).toBe(outputs(tl.sim))
  })

  it('vending_machine: input change in the past continues there; late iCE40 replays the same history', () => {
    const ex = byName('vending_machine')
    const { tl, ice } = make(ex, 'later')
    const r = tl.runTestbench(ex.testbench, runTestbenchRef)
    expect(r.ok && r.failed).toBe(0)
    tl.view(3)
    const port = tl.sim.ports.find((p) => p.direction === 'input' && !p.isClock)!
    const res = tl.perform({ t: 'set', port: port.name, value: Array(port.width).fill(1) })
    expect(res.continuedFrom?.sample).toBe(3)
    tl.perform({ t: 'step' })
    expect(tl.length).toBe(6)
    tl.view(2) // still viewing the past when the iCE40 sim arrives
    tl.attachIce(ice)
    expect(ice.cycle).toBe(tl.sim.cycle)
    expect(outputs(ice)).toBe(outputs(tl.sim))
    tl.live()
    expect(outputs(ice)).toBe(outputs(tl.sim))
    expect(ice.getPortValues()[port.name]).toEqual(Array(port.width).fill(1))
  })

  it('a parse error runs nothing and keeps the trace', () => {
    const { tl } = make(byName('and_gate'))
    tl.perform({ t: 'set', port: 'a', value: [1] })
    const before = tl.trace
    const r = tl.runTestbench('set nope = 1\nfrobnicate', runTestbenchRef)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.map((e) => e.line)).toEqual([1, 2])
    expect(tl.trace).toBe(before)
  })
})

describe('testbench helpers', () => {
  it('formats values and picks default testbenches', () => {
    expect(formatBits([0, 0, 1, 0])).toBe("4'b0100")
    expect(formatBits(['?', 0, 'x'])).toBe("3'bx0?")
    expect(formatBits([1])).toBe('1')
    expect(defaultTestbench(byName('gcd').source)).toBe(byName('gcd').testbench)
    expect(defaultTestbench('module m; endmodule')).toBe(STARTER_TESTBENCH)
  })
})

/** An iCE40 simulator that lies: bit 0 of `port` reads inverted from cycle `from` on. */
function disagreeing(real: Simulator, port: string, from: number): Simulator {
  const lie = (vals: Record<string, Logic[]>) => {
    if (real.cycle < from || !vals[port]) return vals
    const v = vals[port].slice()
    v[0] = v[0] === 1 ? 0 : 1
    return { ...vals, [port]: v }
  }
  return {
    top: real.top,
    ports: real.ports,
    get cycle() {
      return real.cycle
    },
    setInput: (n, v) => real.setInput(n, v),
    step: () => real.step(),
    reset: () => real.reset(),
    getWireValues: () => real.getWireValues(),
    getPortValues: () => lie(real.getPortValues()),
    getOutputs: () => lie(real.getOutputs()),
    snapshot: () => real.snapshot!(),
    restore: (s) => real.restore!(s),
  }
}

const iceResult = (o: TbOutcome | null) => (o?.ice.state === 'done' ? o.ice.result : null)

describe('gate and FPGA verdicts', () => {
  it('every example: both results kept, they agree (sync and time-sliced runs, iCE40 now or later)', async () => {
    for (const ex of EXAMPLES) {
      for (const when of ['now', 'later'] as const) {
        const { tl, ice } = make(ex, when)
        tl.runTestbench(ex.testbench, runTestbench)
        if (when === 'later') {
          expect(tl.outcome!.ice.state).toBe('pending')
          tl.attachIce(ice)
        }
        const o = tl.outcome!
        expect(o.gate.ok && o.gate.failed, ex.name).toBe(0)
        expect(iceResult(o), ex.name).toEqual(o.gate)
        expect(o.mismatch, ex.name).toBeNull()

        const b = make(ex, when, { sliceMs: 0.05 })
        const run = b.tl.runTestbenchAsync(ex.testbench, startTestbench)
        if (when === 'later') b.tl.attachIce(b.ice, { background: true })
        const o2 = await run
        await until(() => b.tl.outcome!.mismatch !== undefined)
        expect(b.tl.outcome!.gate, ex.name).toEqual(o.gate)
        expect(iceResult(b.tl.outcome), ex.name).toEqual(o.gate)
        expect(b.tl.outcome!.mismatch).toBeNull()
        expect(o2.id).toBe(b.tl.outcome!.id)
        expect(outputs(b.ice)).toBe(outputs(b.tl.sim))
      }
    }
  })

  it('a disagreeing iCE40 simulator: FPGA result differs, first mismatch found, jump goes there', async () => {
    const ex = byName('counter4')
    for (const when of ['now', 'later'] as const) {
      const { tl, ice } = make(ex, 'never', { sliceMs: 0.05 })
      const liar = disagreeing(ice, 'count', 6)
      if (when === 'now') tl.attachIce(liar)
      const run = tl.runTestbenchAsync(ex.testbench, startTestbench)
      if (when === 'later') {
        await run
        expect(tl.outcome!.ice.state).toBe('pending')
        expect(tl.outcome!.mismatch).toBeUndefined()
        tl.attachIce(liar, { background: true })
        await until(() => tl.outcome!.mismatch !== undefined)
      } else await run
      const o = tl.outcome!
      expect(o.gate.ok && o.gate.failed).toBe(0)
      const fpga = iceResult(o)!
      expect(fpga.ok && fpga.failed).toBeGreaterThan(0)
      expect(o.mismatch).toMatchObject({ check: 2, line: 7, cycle: 6, port: 'count', ports: ['count'] })
      expect(o.mismatch!.gate).toEqual([1, 0, 1, 0])
      expect(o.mismatch!.ice).toEqual([0, 0, 1, 0])
      // Jump to the mismatch: both simulators at that moment.
      const c = o.gate.ok ? o.gate.checks[o.mismatch!.check] : null
      const i = tl.sampleIndex(c!.sample)!
      expect(tl.view(i)).toBe(true)
      expect(tl.sim.cycle).toBe(6)
      expect(ice.cycle).toBe(6)
      expect(gateStatus(o)).toEqual({ kind: 'pass', text: '6 passed' })
      expect(fpgaStatus(o, 'ok').kind).toBe('fail')
      expect(describeMismatch(o.mismatch!)).toBe("count: gate 4'b0101, FPGA 4'b0100 at cycle 6 (line 7)")
    }
  })

  it('a gate-only design: FPGA stays pending (the UI shows unavailable when placement failed)', () => {
    const ex = byName('and_gate')
    const { tl } = make(ex, 'never')
    tl.runTestbench(ex.testbench, runTestbench)
    expect(tl.outcome!.ice).toEqual({ state: 'pending' })
    expect(tl.outcome!.mismatch).toBeUndefined()
    expect(fpgaStatus(tl.outcome!, 'running')).toEqual({
      kind: 'pending',
      text: 'pending (placing on the iCE40…)',
    })
    expect(fpgaStatus(tl.outcome!, 'failed').kind).toBe('unavailable')
    expect(fpgaStatus(tl.outcome!, 'unsimulated').kind).toBe('unavailable')
    const bad = tl.runTestbench('frobnicate', runTestbench)
    expect(bad.ok).toBe(false)
  })
})

/** Wait (yielding) until `cond` holds. */
async function until(cond: () => boolean, ms = 5_000) {
  const t0 = performance.now()
  while (!cond()) {
    if (performance.now() - t0 > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 0))
  }
}

describe('long runs', () => {
  const ex = byName('counter4')
  const long = (n: number) => `set rst = 1\nstep\nset rst = 0\nstep ${n}\ncheck count == ${n % 16}`

  it('a long run is time-sliced: other tasks run meanwhile, progress is reported', async () => {
    const { tl } = make(ex, 'now', { sliceMs: 2 })
    const progress: number[] = []
    let ticks = 0
    const timer = setInterval(() => ticks++, 0)
    const run = tl.runTestbenchAsync(long(30_000), startTestbench, {
      onProgress: (p) => progress.push(p.cycles),
    })
    expect(tl.running).toBe(true)
    const o = await run
    clearInterval(timer)
    expect(tl.running).toBe(false)
    expect(o.gate.ok && o.gate.passed).toBe(1)
    expect(iceResult(o)).toEqual(o.gate)
    expect(progress.length).toBeGreaterThan(5)
    expect(progress[progress.length - 1]).toBe(30_001)
    expect(ticks).toBeGreaterThan(2)
  })

  it('cancel stops both simulators at the same sample; a later iCE40 replays to the same point', async () => {
    for (const when of ['now', 'later'] as const) {
      const { tl, ice } = make(ex, when, { sliceMs: 1 })
      const ac = new AbortController()
      const run = tl.runTestbenchAsync(long(90_000), startTestbench, {
        signal: ac.signal,
        onProgress: (p) => p.cycles > 2_000 && ac.abort(),
      })
      const o = await run
      expect(o.cancelled).toBeDefined()
      const gate = o.gate
      expect(gate.ok && gate.checks).toEqual([])
      expect(tl.sim.cycle).toBeLessThan(90_000)
      if (when === 'later') tl.attachIce(ice)
      expect(iceResult(tl.outcome)).toEqual(gate)
      expect(ice.cycle).toBe(tl.sim.cycle)
      expect(outputs(ice)).toBe(outputs(tl.sim))
    }
  })

  it('perform during a run stops it first, then applies to both simulators', async () => {
    const { tl, ice } = make(ex, 'now', { sliceMs: 1 })
    const run = tl.runTestbenchAsync(long(50_000), startTestbench)
    await new Promise((r) => setTimeout(r, 5))
    tl.perform({ t: 'step' })
    const o = await run
    expect(o.cancelled).toBeDefined()
    await until(() => tl.iceReady)
    expect(ice.cycle).toBe(tl.sim.cycle)
    expect(outputs(ice)).toBe(outputs(tl.sim))
  })

  it('after eviction, late iCE40 replay, truncation and rewind use the same sample ids', () => {
    const max = 20
    const { tl, ice, sim } = make(ex, 'later', { maxSamples: max })
    // A run longer than the history: its early samples are gone.
    const r = tl.runTestbench(
      'set rst = 1\nstep\nset rst = 0\nstep 5\ncheck count == 5\nstep 30\ncheck count == 3\nstep 3\ncheck count == 6',
      runTestbench,
    )
    expect(r.ok && r.failed).toBe(0)
    if (!r.ok) return
    expect(tl.length).toBe(max)
    expect(tl.sampleIndex(r.checks[0].sample)).toBeNull() // pushed out
    expect(r.checks.slice(1).map((c) => tl.sampleIndex(c.sample))).toEqual([16, 19])
    // More steps push more out: the check ids follow.
    for (let k = 0; k < 7; k++) tl.perform({ t: 'step' })
    expect(r.checks.slice(1).map((c) => tl.sampleIndex(c.sample))).toEqual([9, 12])
    // Rewind to a check, continue from there (truncate), then the iCE40 sim arrives.
    const i = tl.sampleIndex(r.checks[1].sample)!
    tl.view(i)
    expect(sim.cycle).toBe(r.checks[1].cycle)
    tl.perform({ t: 'set', port: 'rst', value: [1] })
    for (let k = 0; k < 25; k++) tl.perform({ t: 'step' }) // evicts again after the truncation
    tl.view(4)
    tl.attachIce(ice)
    for (let j = 0; j < tl.length; j++) {
      tl.view(j)
      expect(ice.cycle, `sample ${j}`).toBe(sim.cycle)
      expect(outputs(ice), `sample ${j}`).toBe(outputs(sim))
      expect(tl.trace!.samples[j].cycle).toBe(sim.cycle)
    }
    tl.live()
    expect(outputs(ice)).toBe(outputs(sim))
  })
})
