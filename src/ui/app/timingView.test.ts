import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import { criticalPath, parseTimingReport } from '../../shared/timing.ts'
import combGateReport from '../../../tests/fixtures/timing/comb_gate.timing.json'
import feedbackCounterReport from '../../../tests/fixtures/timing/feedback_counter.timing.json'
import loneDffReport from '../../../tests/fixtures/timing/lone_dff.timing.json'
import { analyzeGateDepth } from './engine.ts'
import {
  pnrFailureReason,
  chipHighlight,
  fpgaSummary,
  gateHighlight,
  gateSummary,
  stepRows,
} from './timingView.ts'

const ex = (name: string) => EXAMPLES.find((e) => e.name === name)!

describe.each(EXAMPLES.map((e) => [e.name, e] as const))('timing panel data (%s)', (_, e) => {
  const report = e.placed.timing!
  const path = criticalPath(report)!

  it('has a summary and one row per step, each pointing at a placed cell', () => {
    const s = fpgaSummary(report)!
    expect(s.headline).toMatch(/^(Est\. Fmax \d+ MHz|Input → output \d+\.\d\d ns)$/)
    const rows = stepRows(path)
    expect(rows).toHaveLength(path.steps.length)
    const cells = new Set(e.placed.cells.map((c) => c.name))
    for (const r of rows) {
      expect(cells.has(r.cell), r.cell).toBe(true)
      expect(r.frac).toBeGreaterThanOrEqual(0)
      expect(r.frac).toBeLessThanOrEqual(1)
    }
    expect(Math.max(...rows.map((r) => r.frac))).toBeCloseTo(1)
  })

  it('chip highlight lists path cells in order without repeats, and only real nets', () => {
    const h = chipHighlight(e.placed, path)
    expect(h.cells.length).toBeGreaterThan(0)
    expect(new Set(h.cells).size).toBe(h.cells.length)
    for (const r of stepRows(path)) expect(h.cells[r.cellNo - 1]).toBe(r.cell)
    const nets = new Set(e.placed.nets.map((n) => n.name))
    for (const n of h.nets) expect(nets.has(n)).toBe(true)
  })

  it('gate depth (mock seam) finds a valid deepest path', () => {
    const mod = e.fixture.modules[e.name]
    const { paths } = analyzeGateDepth(e.fixture, e.name)
    expect(paths.length).toBeGreaterThan(0)
    for (let i = 1; i < paths.length; i++)
      expect(paths[i - 1].cells.length).toBeGreaterThanOrEqual(paths[i].cells.length)
    for (const p of paths) {
      expect(p.bits).toHaveLength(p.cells.length + 1)
      for (const c of p.cells) expect(mod.cells[c], c).toBeDefined()
      const h = gateHighlight(p)
      expect(h.cells.size).toBe(p.cells.length)
    }
    expect(gateSummary(mod, paths[0])).toMatch(/^\d+ gates? \(.+ → .+\)$/)
  })
})

describe('timing summaries', () => {
  it('gcd: about 154 MHz, split into logic + routing, with headroom over 12 MHz', () => {
    const s = fpgaSummary(ex('gcd').placed.timing!)!
    expect(s.headline).toBe('Est. Fmax 154 MHz')
    expect(s.detail).toMatch(
      /^critical path: register → register 6\.49 ns, \d+\.\d logic \+ \d+\.\d routing$/,
    )
    expect(s.headroom).toBe('12.8× the 12 MHz reference clock frequency')
    expect(s.tooSlow).toBe(false)
  })

  it('ripple_adder4: no clock, input → output delay in ns', () => {
    const s = fpgaSummary(ex('ripple_adder4').placed.timing!)!
    expect(s.headline).toBe('Input → output 6.12 ns')
    expect(s.detail).toMatch(/combinational \(no registers\), so no clock and no Fmax$/)
    expect(s.headroom).toBeNull()
  })

  it('ripple_adder4 gate depth: a carry chain from an input to an output', () => {
    const e = ex('ripple_adder4')
    const [deepest] = analyzeGateDepth(e.fixture, e.name).paths
    expect(deepest.kind).toBe('in-to-out')
    expect(deepest.cells.length).toBeGreaterThanOrEqual(4)
  })

  it('routing steps select the cell they feed, logic steps their own cell', () => {
    const p = criticalPath(ex('gcd').placed.timing!)!
    const rows = stepRows(p)
    p.steps.forEach((s, i) => expect(rows[i].cell).toBe(s.type === 'routing' ? s.to.cell : s.from.cell))
    expect(rows.filter((r) => r.bar === 'routing').every((r) => r.type === 'routing')).toBe(true)
  })
})

// Real nextpnr reports (scripts/gen-timing-fixtures.ts). The headline's delay and label name the same path.
describe('timing headline follows the path kind (audit finding 2)', () => {
  it('combinational gate: input → output, no clock', () => {
    const r = parseTimingReport(combGateReport, ['a', 'b', 'y'])
    expect(r.clocks).toEqual([])
    const s = fpgaSummary(r)!
    const p = criticalPath(r)!
    expect(p.kind).toBe('in-to-out')
    expect(s.headline).toBe(`Input → output ${p.delayNs.toFixed(2)} ns`)
    expect(s.detail).toContain('no clock')
    expect(s.headroom).toBeNull()
  })

  it('lone DFF: register paths but no reg-to-reg Fmax; never called clockless', () => {
    const r = parseTimingReport(loneDffReport, ['clk', 'd', 'q'])
    expect(r.clocks).toEqual([])
    expect(r.paths.map((p) => p.kind).sort()).toEqual(['in-to-reg', 'reg-to-out'])
    const crit = criticalPath(r)!
    const s = fpgaSummary(r)!
    expect(s.headline).toBe(
      `${crit.kind === 'reg-to-out' ? 'Register → output' : 'Input → register'} ${crit.delayNs.toFixed(2)} ns`,
    )
    expect(s.detail).toMatch(/ · No register-to-register Fmax reported$/)
    expect(s.detail).not.toMatch(/no clock|combinational/i)
    expect(s.headroom).toBeNull()
    // The other path, when picked, is labeled and timed as itself.
    const other = r.paths.find((p) => p !== crit)!
    expect(fpgaSummary(r, other)!.headline).toMatch(
      new RegExp(`^(Register → output|Input → register) ${other.delayNs.toFixed(2)} ns$`),
    )
    expect(fpgaSummary(r, other)!.headline).not.toBe(s.headline)
  })

  it('feedback counter: estimated Fmax from the reg-to-reg path, as a ratio to the reference clock', () => {
    const r = parseTimingReport(feedbackCounterReport, ['clk', 'count'])
    expect(r.clocks.map((c) => c.port)).toEqual(['clk'])
    const crit = criticalPath(r)!
    expect(crit.kind).toBe('reg-to-reg')
    const s = fpgaSummary(r)!
    expect(s.headline).toBe(`Est. Fmax ${Math.round(r.clocks[0].fmaxMHz)} MHz`)
    expect(s.detail).toMatch(
      new RegExp(`^critical path: register → register ${crit.delayNs.toFixed(2)} ns, `),
    )
    expect(s.headroom).toMatch(/^\d+\.\d× the 12 MHz reference clock frequency$/)
    expect(s.headroom).not.toContain('faster')
    const out = r.paths.find((p) => p.kind === 'reg-to-out')!
    expect(fpgaSummary(r, out)!.detail).toMatch(
      new RegExp(`^register → output ${out.delayNs.toFixed(2)} ns, `),
    )
  })
})

describe('pnrFailureReason', () => {
  it('explains a design that does not fit', () => {
    const m = "Unable to place cell 'p_SB_LUT4_O_LC', no BELs remaining to implement cell type 'ICESTORM_LC'"
    const msg = (message: string) => ({ message })
    expect(pnrFailureReason([msg(m)])).toBe(
      "Doesn't fit: the design needs more logic cells than the chip's 1280.",
    )
    expect(pnrFailureReason([msg("no BELs remaining to implement cell type 'SB_IO'")])).toMatch(/I\/O pins/)
  })
  it('keeps other messages, shortened', () => {
    expect(pnrFailureReason([{ message: 'boom' }])).toBe('boom')
    expect(pnrFailureReason([{ message: 'x'.repeat(300) }])).toHaveLength(158)
  })
  it('uses a classified message as-is (engine already wrote it in plain words)', () => {
    const long = `Design too large for the iCE40-HX1K: ${'x'.repeat(200)}`
    expect(pnrFailureReason([{ message: 'raw' }, { message: long, kind: 'too-large' }])).toBe(long)
  })
})
