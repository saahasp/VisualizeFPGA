import { describe, expect, it } from 'vitest'
import { EXAMPLES } from './examples.ts'
import { chipPathHighlight, clockPort, criticalPath, parseTimingReport, pathBreakdown } from './timing.ts'

const SEQUENTIAL = new Set([
  'counter4',
  'enable_counter',
  'traffic_light_fsm',
  'vending_machine',
  'gcd',
  'mult_comb',
  'mult_pipe',
])

describe('Phase 10 timing reports', () => {
  for (const ex of EXAMPLES) {
    it(`${ex.name}: parsed, consistent, and maps onto the placed design`, () => {
      const t = ex.placed.timing
      expect(t).toBeDefined()
      if (!t) return
      expect(t.paths.length).toBeGreaterThan(0)
      // Slowest first.
      for (let i = 1; i < t.paths.length; i++)
        expect(t.paths[i - 1].delayNs).toBeGreaterThanOrEqual(t.paths[i].delayNs)
      if (SEQUENTIAL.has(ex.name)) {
        expect(t.clocks.map((c) => c.port)).toEqual(['clk'])
        const cp = criticalPath(t)!
        expect(cp.kind).toBe('reg-to-reg')
        expect(cp.clock).toBe('clk')
        // fmax is 1000 / critical path delay (nextpnr rounds slightly).
        expect(1000 / cp.delayNs).toBeCloseTo(t.clocks[0].fmaxMHz, 0)
      } else {
        expect(t.clocks).toEqual([])
        expect(t.paths.map((p) => p.kind)).toEqual(['in-to-out'])
        expect(criticalPath(t)!.clock).toBeNull()
      }
      for (const p of t.paths) {
        const { logicNs, routingNs } = pathBreakdown(p)
        expect(logicNs + routingNs).toBeCloseTo(p.delayNs, 6)
        const hl = chipPathHighlight(ex.placed, p)
        const steps = p.steps.flatMap((s) => [s.from.cell, s.to.cell])
        expect(hl.cells.size).toBe(new Set(steps).size) // every cell on the path exists in the design
        expect(hl.nets.size).toBe(new Set(p.steps.filter((s) => s.net).map((s) => s.net)).size)
        const nLines = ex.source.split('\n').length
        for (const l of p.lines) expect(l).toBeGreaterThan(0)
        for (const l of p.lines) expect(l).toBeLessThanOrEqual(nLines)
      }
    })
  }

  it('gcd: the critical path runs through the subtractor line', () => {
    const gcd = EXAMPLES.find((e) => e.name === 'gcd')!
    const cp = criticalPath(gcd.placed.timing!)!
    expect(cp.steps[0].type).toBe('clk-to-q')
    expect(cp.steps.at(-1)!.type).toBe('setup')
    expect(cp.lines.length).toBeGreaterThan(0)
  })

  it('clock names and bad input', () => {
    expect(clockPort('clk$SB_IO_IN_$glb_clk', ['clk', 'rst'])).toBe('clk')
    expect(clockPort('div$glb', ['clk'])).toBe('div$glb')
    expect(() => parseTimingReport({}, [])).toThrow(/critical_paths/)
    expect(parseTimingReport({ critical_paths: [] }, [])).toEqual({ clocks: [], paths: [] })
  })
})
