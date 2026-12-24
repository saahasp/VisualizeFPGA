import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import type { SynthResult } from '../../shared/types.ts'
import {
  allFlowErrors,
  allFlowWarnings,
  analysisStage,
  ENGINE,
  parsedByBadge,
  pnrStage,
  synthStage,
  type AnalysisState,
  type FlowEngine,
  type FlowInfo,
  type PnrState,
} from './designFlow.ts'

const auto = { frontend: 'auto' } as const
const engine = (over: Partial<FlowEngine>): FlowEngine => ({ ...ENGINE, ...over })
const reject = () => Promise.reject(new Error('no tools in this test'))
/** No real tool may run: only bundled results. */
const offline = engine({ synthesize: reject, placeAndRoute: reject, analyzeDesign: reject })

describe('synthStage', () => {
  for (const ex of EXAMPLES)
    it(`${ex.name}: unedited example uses bundled results and builds a timeline`, async () => {
      const r = await synthStage(ex.source, auto, offline)
      expect(r.ok).toBe(true)
      if (!r.ok) return
      expect(r.ranTool).toBe(false)
      expect(r.info.precomputed).toBe(true)
      expect(r.pre).toBeDefined()
      expect(r.design.source).toBe(ex.source)
      expect(r.design.sim).toBe(r.timeline.sim)
      expect(r.design.hierarchy).toBeDefined()
    })

  it('runs the synthesizer for an edited design and reports a failure with a fallback message', async () => {
    const calls: unknown[] = []
    const failed: SynthResult = { ok: false, errors: [], log: 'yosys log' }
    const r = await synthStage(
      'module m; endmodule // edited',
      { frontend: 'slang', top: 'm' },
      engine({ synthesize: async (...a) => (calls.push(a), failed) }),
    )
    expect(calls).toEqual([['module m; endmodule // edited', 'm', { frontend: 'slang' }]])
    expect(r).toEqual({
      ok: false,
      log: 'yosys log',
      info: { warnings: [] },
      errors: [{ message: 'Synthesis failed (no error message)' }],
      ranTool: true,
    })
  })

  it('a simulator that cannot be built is an error, but the synthesis info is kept', async () => {
    const ex = EXAMPLES[0]
    const r = await synthStage(
      ex.source,
      auto,
      engine({
        createSimulator: () => {
          throw new Error('boom')
        },
      }),
    )
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors).toEqual([{ message: 'Simulator: boom' }])
    expect(r.info.precomputed).toBe(true)
  })

  it('an engine crash rejects', async () => {
    await expect(synthStage('module edited; endmodule', auto, offline)).rejects.toThrow('no tools')
  })
})

describe('pnrStage and analysisStage', () => {
  for (const ex of EXAMPLES)
    it(`${ex.name}: bundled placement gives a chip with an iCE40 simulator, bundled analysis is ok`, async () => {
      const s = await synthStage(ex.source, auto, offline)
      if (!s.ok || !s.pre) throw new Error('expected bundled results')
      const p = await pnrStage(ex.source, s.design.top, 'auto', s.pre.pnr, offline)
      expect(p.state.status).toBe('ok')
      expect(p.chip?.design).toBe(s.pre.pnr.design)
      expect(p.chip?.sim).not.toBeNull()
      const a = await analysisStage(ex.source, s.design.top, 'auto', s.pre.analysis, offline)
      expect(a.state.status).toBe('ok')
    })

  it('failures get a fallback message', async () => {
    const fail = async () => ({ ok: false as const, errors: [], log: 'L' })
    const p = await pnrStage('x', 't', 'auto', undefined, engine({ placeAndRoute: fail }))
    expect(p).toEqual({
      log: 'L',
      state: { status: 'failed', errors: [{ message: 'Place & route failed' }] },
      chip: null,
    })
    const a = await analysisStage('x', 't', 'auto', undefined, engine({ analyzeDesign: fail }))
    expect(a.state).toEqual({ status: 'failed', errors: [{ message: 'FSM-D analysis failed' }] })
  })

  it('a placed design the iCE40 simulator cannot model has a chip without a simulator', async () => {
    const ex = EXAMPLES[0]
    const unsimulated = { error: { message: 'Simulation unavailable: RAM' }, cells: [] }
    const p = await pnrStage(
      'x',
      't',
      'auto',
      { ok: true, log: '', design: { ...ex.placed, unsimulated } },
      engine({
        createIce40Simulator: () => {
          throw new Error('must not be called')
        },
      }),
    )
    expect(p.state.status).toBe('ok')
    expect(p.chip?.sim).toBeNull()
  })
})

describe('combined errors, warnings and the parser badge', () => {
  const e = (message: string, line?: number) => ({ message, line })
  const failedPnr: PnrState = { status: 'failed', errors: [e('no fit', 3)] }
  const failedAnalysis: AnalysisState = { status: 'failed', errors: [e('bad fsm')] }

  it('prefixes P&R and FSM-D problems', () => {
    expect(allFlowErrors([e('syntax', 1)], failedPnr, failedAnalysis)).toEqual([
      e('syntax', 1),
      e('[P&R] no fit', 3),
      e('[FSM-D] bad fsm'),
    ])
    expect(allFlowErrors([], { status: 'running' }, { status: 'idle' })).toEqual([])
    const ok = { status: 'ok' as const, warnings: [e('fell back')], frontend: 'verilog' as const }
    expect(
      allFlowWarnings({ warnings: [e('slang failed', 2)] }, ok, { ...ok, analysis: {} as never }),
    ).toEqual([e('slang failed', 2), e('[P&R] fell back'), e('[FSM-D] fell back')])
  })

  it('the badge names the gate frontend and lists every flow', () => {
    const synth: FlowInfo = { frontend: 'slang', warnings: [], precomputed: true }
    expect(parsedByBadge(false, synth, { status: 'idle' }, { status: 'idle' })).toBeNull()
    expect(parsedByBadge(true, { warnings: [] }, { status: 'idle' }, { status: 'idle' })).toBeNull()
    const b = parsedByBadge(
      true,
      synth,
      { status: 'ok', frontend: 'verilog', warnings: [e('slang failed')] },
      { status: 'running' },
    )
    expect(b?.text).toBe('slang')
    expect(b?.fallback).toBe(true)
    expect(b?.title).toContain('Gates: slang (precomputed example)')
    expect(b?.title).toContain('FPGA: read_verilog (fallback)')
    expect(b?.title).not.toContain('FSM-D')
    expect(b?.title).toContain('Precomputed example')
  })
})
