import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../../shared/examples.ts'
import { createSimulator } from '../../../engine/sim/index.ts'
import { createMockTraceRecorder, mockAnalyzeDesign } from './mockTrace.ts'

const ex = (name: string) => EXAMPLES.find((e) => e.name === name)!

describe('mock trace recorder', () => {
  it('records ports then named wires, new trace object per sample', () => {
    const e = ex('counter4')
    const sim = createSimulator(e.fixture, 'counter4')
    const rec = createMockTraceRecorder(sim, e.fixture, 'counter4')
    expect(rec.trace.signals.map((s) => s.name)).toEqual(['clk', 'rst', 'count'])
    const t0 = rec.trace
    rec.sample()
    sim.step()
    rec.sample()
    sim.step()
    rec.sample()
    expect(rec.trace).not.toBe(t0)
    const count = rec.trace.signals.findIndex((s) => s.name === 'count')
    expect(rec.trace.samples.map((s) => s.values[count])).toEqual([
      [0, 0, 0, 0],
      [1, 0, 0, 0],
      [0, 1, 0, 0],
    ])
    expect(rec.trace.samples.map((s) => s.cycle)).toEqual([0, 1, 2])
    rec.clear()
    expect(rec.trace.samples).toHaveLength(0)
  })

  it('includes internal named wires (gcd a, b, state)', () => {
    const e = ex('gcd')
    const rec = createMockTraceRecorder(createSimulator(e.fixture, 'gcd'), e.fixture, 'gcd')
    const internal = rec.trace.signals.filter((s) => s.kind === 'internal').map((s) => s.name)
    expect(internal).toEqual(expect.arrayContaining(['a', 'b', 'state']))
  })

  it('drops the oldest samples beyond maxSamples', () => {
    const e = ex('counter4')
    const sim = createSimulator(e.fixture, 'counter4')
    const rec = createMockTraceRecorder(sim, e.fixture, 'counter4', { maxSamples: 3 })
    for (let i = 0; i < 5; i++) {
      rec.sample()
      sim.step()
    }
    expect(rec.trace.samples.map((s) => s.cycle)).toEqual([2, 3, 4])
  })

  it('writes VCD with one timestep per sample and only changes', () => {
    const e = ex('counter4')
    const sim = createSimulator(e.fixture, 'counter4')
    const rec = createMockTraceRecorder(sim, e.fixture, 'counter4')
    rec.sample()
    sim.step()
    rec.sample()
    rec.sample() // no change -> no timestep
    const vcd = rec.toVcd()
    expect(vcd).toContain('$var wire 4 # count $end')
    expect(vcd).toContain('$enddefinitions $end')
    expect(vcd).toMatch(/#0\n0!\n0"\nb0000 #/)
    expect(vcd).toMatch(/#1\nb0001 #/)
    expect(vcd).not.toContain('#2')
  })

  it('mock analysis returns fixtures for examples, errors otherwise', async () => {
    const r = await mockAnalyzeDesign(ex('gcd').source)
    expect(r.ok && r.analysis.fsms).toHaveLength(1)
    expect((await mockAnalyzeDesign('module m; endmodule')).ok).toBe(false)
  })
})
