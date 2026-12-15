import { describe, expect, it } from 'vitest'
import { EXAMPLES } from './examples.ts'
import { matchExample, PRECOMPUTED_LOG, precomputedResults } from './precomputed.ts'

const counter = EXAMPLES.find((e) => e.name === 'counter4')!

describe('precomputed example results (Phase 7)', () => {
  it('matches only unedited examples with default options', () => {
    expect(matchExample(EXAMPLES, counter.source)).toBe(counter)
    expect(matchExample(EXAMPLES, counter.source, 'counter4', { frontend: 'auto' })).toBe(counter)
    expect(matchExample(EXAMPLES, counter.source + ' ')).toBeUndefined()
    expect(matchExample(EXAMPLES, counter.source, 'other')).toBeUndefined()
    expect(matchExample(EXAMPLES, counter.source, undefined, { frontend: 'slang' })).toBeUndefined()
    expect(matchExample(EXAMPLES, counter.source, undefined, { frontend: 'verilog' })).toBeUndefined()
  })

  it('every example: ok results flagged precomputed, with the recorded frontends', () => {
    for (const ex of EXAMPLES) {
      const r = precomputedResults(ex)
      for (const flow of [r.synth, r.pnr, r.analysis]) {
        expect(flow).toMatchObject({ ok: true, precomputed: true, log: PRECOMPUTED_LOG })
        expect(['slang', 'verilog']).toContain(flow.frontend)
      }
      expect(r.synth.top).toBe(ex.name)
      expect(r.synth.netlist).toEqual(ex.fixture)
      expect(r.synth.hierarchy).toEqual(ex.hierarchy)
      expect(r.pnr.design.top).toBe(ex.name)
      expect(r.analysis.analysis.fsms).toEqual(ex.analysis.fsms)
    }
  })

  it('sv_alu keeps the FSM-D fallback warning a real run shows', () => {
    const r = precomputedResults(EXAMPLES.find((e) => e.name === 'sv_alu')!)
    expect(r.analysis.frontend).toBe('slang')
    expect(r.analysis.warnings).toEqual([expect.objectContaining({ line: 12 })])
    expect(r.synth.warnings).toEqual([])
  })

  it('returns copies: mutating a result never changes the fixtures', () => {
    const r = precomputedResults(counter)
    r.synth.netlist.modules.counter4.cells = {}
    r.pnr.design.top = 'x'
    expect(Object.keys(counter.fixture.modules.counter4.cells).length).toBeGreaterThan(0)
    expect(precomputedResults(counter).pnr.design.top).toBe('counter4')
  })
})
