import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import type { Example } from '../../shared/examples.ts'
import {
  createIce40Simulator,
  createSimulator,
  createTraceRecorder,
  hasTestbenchRunner,
  runTestbench,
} from './engine.ts'
import {
  defaultTestbench,
  describeCheck,
  formatBits,
  lineStatus,
  STARTER_TESTBENCH,
  summarize,
} from './testbench.ts'
import { runTestbenchRef } from './testbenchRef.testutil.ts'
import { MAX_SAMPLES, Timeline } from './timeline.ts'

const byName = (n: string) => EXAMPLES.find((e) => e.name === n)!

function make(ex: Example, withIce: 'now' | 'later' | 'never' = 'now') {
  const sim = createSimulator(ex.fixture, ex.name)
  const rec = createTraceRecorder(sim, ex.fixture, ex.name, { maxSamples: MAX_SAMPLES })
  const tl = new Timeline(sim, rec)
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
