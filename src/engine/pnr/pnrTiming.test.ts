// Phase 10: nextpnr's --report reaches PlacedDesign.timing (real nextpnr, Node).
import { describe, expect, it } from 'vitest'
import mult24Source from '../../../tests/stress/mult24.sv?raw'
import { EXAMPLES } from '../../shared/examples.ts'
import { criticalPath } from '../../shared/timing.ts'
import { pnrCore } from './pnrCore.ts'

const source = (name: string) => EXAMPLES.find((e) => e.name === name)!.source

async function place(src: string, top?: string) {
  const r = await pnrCore(src, top)
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  expect(r.design.timing).toBeDefined()
  return r.design
}

describe('placeAndRoute timing (nextpnr --report)', () => {
  it('edited counter4 (8 bits) carries design.timing with a clock and a reg-to-reg path', async () => {
    const src = source('counter4').replace('[3:0] count', '[7:0] count').replace(/4'd/g, "8'd")
    const d = await place(src, 'counter4')
    const t = d.timing!
    expect(t.clocks).toHaveLength(1)
    expect(t.clocks[0].port).toBe('clk')
    expect(t.clocks[0].fmaxMHz).toBeGreaterThan(12)
    const crit = criticalPath(t)!
    expect(crit.kind).toBe('reg-to-reg')
    expect(crit.clock).toBe('clk')
    expect(1000 / crit.delayNs).toBeCloseTo(t.clocks[0].fmaxMHz, 0)
    const cells = new Set(d.cells.map((c) => c.name))
    for (const s of crit.steps) expect(cells.has(s.from.cell) && cells.has(s.to.cell)).toBe(true)
    expect(crit.lines.length).toBeGreaterThan(0)
  })

  it('edited combinational example: in-to-out path only, no clocks', async () => {
    const src = source('mux2').replace('module mux2', '// edited\nmodule mux2')
    const t = (await place(src, 'mux2')).timing!
    expect(t.clocks).toEqual([])
    expect(t.paths.length).toBeGreaterThan(0)
    expect(t.paths.every((p) => p.kind === 'in-to-out' && p.clock === null)).toBe(true)
  })

  it('a design that does not fit (tests/stress/mult24.sv) fails cleanly: too-large, with counts', async () => {
    const r = await pnrCore(mult24Source, 'mult24')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0].kind).toBe('too-large')
    expect(r.errors[0].message).toMatch(
      /^Design too large for the iCE40-HX1K: it needs \d+ logic cells \(the chip has 1280\)\.$/,
    )
  }, 120_000)

  it('clock port not named clk', async () => {
    const src = source('counter4').replace(/\bclk\b/g, 'clock')
    const t = (await place(src, 'counter4')).timing!
    expect(t.clocks.map((c) => c.port)).toEqual(['clock'])
    expect(criticalPath(t)).toMatchObject({ kind: 'reg-to-reg', clock: 'clock' })
  })

  it('two clocks (cross-domain path)', async () => {
    const src = [
      'module two_clk(input logic clk_a, input logic clk_b, input logic d, output logic q);',
      '  logic [3:0] a;',
      "  always_ff @(posedge clk_a) a <= a + {3'd0, d};",
      '  logic [3:0] b;',
      '  always_ff @(posedge clk_b) b <= b ^ a;',
      '  assign q = ^b;',
      'endmodule',
    ].join('\n')
    const t = (await place(src, 'two_clk')).timing!
    expect(t.clocks.map((c) => c.port).sort()).toEqual(['clk_a', 'clk_b'])
    // Each clock's fmax is its own slowest same-domain path. nextpnr also reports the clk_a -> clk_b path;
    // parseTimingReport labels it reg-to-reg with clock clk_a (see the Phase 10 report to the lead).
    for (const c of t.clocks) {
      const own = t.paths.filter((p) => p.kind === 'reg-to-reg' && p.clock === c.port)
      expect(own.some((p) => Math.abs(1000 / p.delayNs - c.fmaxMHz) < 1)).toBe(true)
    }
  })
})
