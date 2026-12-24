// Phase 5: SystemVerilog frontend policy (slang / read_verilog) across all three flows.
import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import type { FlowOptions, Logic, SynthError } from '../../shared/types.ts'
import type { SvFrontend } from '../../shared/yosys.ts'
import { analysisCore } from '../analysis/analysisCore.ts'
import { pnrCore } from '../pnr/pnrCore.ts'
import { createIce40Simulator, createSimulator } from '../sim/index.ts'
import { assertLockstep } from '../sim/lockstep.testutil.ts'
import { frontendOrder, withFrontends } from './frontend.ts'
import { synthCore } from './synthCore.ts'

type Res = { ok: true; log: string } | { ok: false; errors: SynthError[]; log: string }
const fake = (outcomes: Partial<Record<SvFrontend, Res & { retry?: boolean }>>) => {
  const calls: SvFrontend[] = []
  const attempt = async (f: SvFrontend) => {
    calls.push(f)
    const r = outcomes[f]!
    return { result: r, retry: r.ok ? false : (r.retry ?? true) }
  }
  return { calls, attempt }
}
const err = (message: string, line?: number): Res => ({
  ok: false,
  errors: [{ message, line }],
  log: message,
})

describe('frontend policy helper', () => {
  it('orders frontends per flow; an explicit choice runs only that one', () => {
    expect(frontendOrder('gates')).toEqual(['slang', 'verilog'])
    expect(frontendOrder('ice40', { frontend: 'auto' })).toEqual(['slang', 'verilog'])
    expect(frontendOrder('analysis')).toEqual(['verilog', 'slang'])
    for (const flow of ['gates', 'ice40', 'analysis'] as const) {
      expect(frontendOrder(flow, { frontend: 'slang' })).toEqual(['slang'])
      expect(frontendOrder(flow, { frontend: 'verilog' })).toEqual(['verilog'])
    }
  })

  it('first ok: frontend set, no warnings, no second run', async () => {
    const f = fake({ slang: { ok: true, log: 'a' } })
    expect(await withFrontends(['slang', 'verilog'], f.attempt)).toMatchObject({
      ok: true,
      frontend: 'slang',
      warnings: [],
    })
    expect(f.calls).toEqual(['slang'])
  })

  it('fallback ok: frontend = fallback, warnings = first errors, both logs kept', async () => {
    const f = fake({ slang: err('bad', 2), verilog: { ok: true, log: 'v' } })
    const r = await withFrontends(['slang', 'verilog'], f.attempt)
    expect(r).toMatchObject({ ok: true, frontend: 'verilog', warnings: [{ message: 'bad', line: 2 }] })
    expect(r.log).toContain('bad')
    expect(r.log).toContain('v')
  })

  it('both fail: the FIRST frontend errors', async () => {
    const f = fake({ verilog: err('first', 12), slang: err('second', 3) })
    expect(await withFrontends(['verilog', 'slang'], f.attempt)).toEqual(err('first', 12))
  })

  it('a non-frontend failure (e.g. placement) is final: no fallback', async () => {
    const f = fake({ slang: { ...err('cannot place'), retry: false }, verilog: { ok: true, log: '' } })
    expect((await withFrontends(['slang', 'verilog'], f.attempt)).ok).toBe(false)
    expect(f.calls).toEqual(['slang'])
  })
})

const FLOWS = {
  gates: (src: string, top: string, opts: FlowOptions) => synthCore(src, top, opts),
  ice40: (src: string, top: string, opts: FlowOptions) => pnrCore(src, top, opts),
  analysis: (src: string, top: string, opts: FlowOptions) => analysisCore(src, top, opts),
}

describe('every flow x every frontend x every example', () => {
  for (const [flow, run] of Object.entries(FLOWS)) {
    for (const ex of EXAMPLES) {
      it(`${flow}: ${ex.name}`, async () => {
        const isSv = ex.name === 'sv_alu'
        // Explicit frontends: no fallback.
        const slang = await run(ex.source, ex.name, { frontend: 'slang' })
        expect(slang).toMatchObject({ ok: true, frontend: 'slang', warnings: [] })
        const verilog = await run(ex.source, ex.name, { frontend: 'verilog' })
        if (isSv) {
          expect(verilog.ok).toBe(false)
          if (!verilog.ok)
            expect(verilog.errors[0]).toMatchObject({
              line: 12,
              message: expect.stringMatching(/syntax error/),
            })
        } else {
          expect(verilog).toMatchObject({ ok: true, frontend: 'verilog', warnings: [] })
        }
        // auto: the flow's preferred frontend; only sv_alu falls back (analysis), and that expected
        // read_verilog failure is not a warning (it stays in the log).
        const auto = await run(ex.source, ex.name, {})
        if (!auto.ok) throw new Error(JSON.stringify(auto.errors))
        if (flow !== 'analysis') expect(auto).toMatchObject({ frontend: 'slang', warnings: [] })
        else if (!isSv) expect(auto).toMatchObject({ frontend: 'verilog', warnings: [] })
        else {
          expect(auto.frontend).toBe('slang')
          expect(auto.warnings).toEqual([])
          expect(auto.log).toMatch(/verilog failed; retried with slang/)
        }
      })
    }
  }
})

describe('fallback and errors on real designs', () => {
  // read_verilog accepts an implicitly declared net (with a warning); slang rejects it.
  const implicit =
    'module imp(input logic a, output logic y);\n  assign y = a & n;\n  assign n = 1;\nendmodule\n'

  it('gates auto: slang fails, read_verilog succeeds -> ok with slang errors as warnings', async () => {
    const r = await synthCore(implicit)
    if (!r.ok) throw new Error(JSON.stringify(r.errors))
    expect(r.frontend).toBe('verilog')
    expect(r.warnings).toEqual([{ message: "identifier 'n' used before its declaration", line: 2 }])
    // Phase 6: the fallback frontend still gets direct mapping and a hierarchy.
    expect(r.hierarchy).toMatchObject({ path: '', module: 'imp', children: [] })
    expect(r.log).not.toContain('retried with abc')
    const sim = createSimulator(r.netlist, r.top)
    sim.setInput('a', 1)
    expect(sim.getOutputs().y).toEqual([1])
  })

  it('iCE40 auto falls back the same way', async () => {
    const r = await pnrCore(implicit)
    expect(r).toMatchObject({
      ok: true,
      frontend: 'verilog',
      warnings: [expect.objectContaining({ line: 2 })],
    })
  })

  it('explicit slang: no fallback, ok:false with the slang error', async () => {
    const r = await synthCore(implicit, undefined, { frontend: 'slang' })
    expect(r).toMatchObject({ ok: false, errors: [{ line: 2 }] })
  })

  it('slang: several errors, each with its line; no line-less follow-up; no ANSI', async () => {
    const src =
      "module m(input logic a, output logic y);\n  assign y = a\n  assign q = b;\n  wire [3:0] w = 4'd1 +;\nendmodule\n"
    for (const r of [await synthCore(src), await analysisCore(src, undefined, { frontend: 'slang' })]) {
      expect(r.ok).toBe(false)
      if (r.ok) continue
      expect(r.errors).toEqual([
        { message: "expected ';'", line: 2, kind: 'invalid-hdl' },
        { message: "use of undeclared identifier 'b'", line: 3, kind: 'invalid-hdl' },
        { message: 'expected expression', line: 4, kind: 'invalid-hdl' },
      ])
      expect(JSON.stringify(r)).not.toContain('\\u001b')
      expect(r.log).toContain('Design elaboration failed') // still in the log, just not an error entry
    }
  })

  it('both fail under auto: errors are the first frontend (slang for gates, verilog for analysis)', async () => {
    const src = 'module bad(input logic a, output logic y);\n  assign y = a\nendmodule\n'
    const gates = await synthCore(src)
    const ana = await analysisCore(src)
    expect(gates).toMatchObject({ ok: false, errors: [{ line: 2, message: "expected ';'" }] })
    expect(ana).toMatchObject({
      ok: false,
      errors: [{ line: 3, message: expect.stringMatching(/syntax error/) }],
    })
  })
})

describe('sv_alu (package, enum, packed struct, interface, unique case)', () => {
  const ex = EXAMPLES.find((e) => e.name === 'sv_alu')!
  const DECLARED = ['a', 'b', 'op', 'y', 'flags']
  const OP = { ADD: 0, SUB: 1, AND: 2, OR: 3 }
  // flags_t is packed MSB-first {zero, carry, negative}; bits are LSB-first.
  const flags = (o: Record<string, Logic[]>) => ({
    zero: o.flags[2],
    carry: o.flags[1],
    negative: o.flags[0],
  })
  const int = (bits: Logic[]) => bits.reduce<number>((a, b, i) => a | ((b === 1 ? 1 : 0) << i), 0)

  it('ports are in declaration order in every flow (slang moves enum/struct ports last)', async () => {
    const g = await synthCore(ex.source)
    const p = await pnrCore(ex.source)
    const a = await analysisCore(ex.source)
    if (!g.ok || !p.ok || !a.ok) throw new Error('flow failed')
    expect(Object.keys(g.netlist.modules.sv_alu.ports)).toEqual(DECLARED)
    expect(p.design.portOrder).toEqual(DECLARED)
    expect(Object.keys(a.analysis.netlist.modules.sv_alu.ports)).toEqual(DECLARED)
    expect(createSimulator(g.netlist, g.top).ports.map((x) => x.name)).toEqual(DECLARED)
    expect(createIce40Simulator(p.design).ports.map((x) => x.name)).toEqual(DECLARED)
    expect(Object.keys(ex.fixture.modules.sv_alu.ports)).toEqual(DECLARED)
  })

  it('computes ADD/SUB/AND/OR with flags in the gate and the iCE40 simulator', async () => {
    const g = await synthCore(ex.source)
    const p = await pnrCore(ex.source)
    if (!g.ok || !p.ok) throw new Error('flow failed')
    const cases: [keyof typeof OP, number, number, number, { zero: Logic; carry: Logic; negative: Logic }][] =
      [
        ['ADD', 7, 9, 0, { zero: 1, carry: 1, negative: 0 }], // 16: wraps to 0 with carry
        ['ADD', 3, 4, 7, { zero: 0, carry: 0, negative: 0 }],
        ['SUB', 3, 5, 14, { zero: 0, carry: 1, negative: 1 }], // -2 = 1110, borrow out
        ['SUB', 9, 9, 0, { zero: 1, carry: 0, negative: 0 }],
        ['AND', 12, 10, 8, { zero: 0, carry: 0, negative: 1 }],
        ['OR', 5, 2, 7, { zero: 0, carry: 0, negative: 0 }],
      ]
    for (const sim of [createSimulator(g.netlist, g.top), createIce40Simulator(p.design)]) {
      for (const [op, a, b, y, f] of cases) {
        sim.setInput('op', OP[op])
        sim.setInput('a', a)
        sim.setInput('b', b)
        const out = sim.getOutputs()
        expect(int(out.y), `${op} ${a},${b}`).toBe(y)
        expect(flags(out), `${op} ${a},${b}`).toEqual(f)
      }
    }
  })

  it('gate and iCE40 simulators agree on 300 random actions (fixtures and fresh flows)', async () => {
    assertLockstep(createSimulator(ex.fixture, ex.name), createIce40Simulator(ex.placed), 5)
    const g = await synthCore(ex.source)
    const p = await pnrCore(ex.source)
    if (!g.ok || !p.ok) throw new Error('flow failed')
    assertLockstep(createSimulator(g.netlist, g.top), createIce40Simulator(p.design), 6)
  })
})

describe('FSM state names by frontend (traffic_light_fsm)', () => {
  const ex = EXAMPLES.find((e) => e.name === 'traffic_light_fsm')!

  it('auto (read_verilog) keeps enum names; explicit slang has codes only', async () => {
    const auto = await analysisCore(ex.source)
    const slang = await analysisCore(ex.source, undefined, { frontend: 'slang' })
    if (!auto.ok || !slang.ok) throw new Error('analysis failed')
    expect(auto.frontend).toBe('verilog')
    const [va] = auto.analysis.fsms
    const [sa] = slang.analysis.fsms
    expect(va.states.map((s) => [s.code, s.name])).toEqual([
      ['00', 'GREEN'],
      ['10', 'RED'],
      ['01', 'YELLOW'],
    ])
    // slang: same FSM (register "state", same codes, transitions) but no enum names.
    expect(sa.name).toBe('state')
    expect(sa.states.map((s) => [s.code, s.name])).toEqual([
      ['00', null],
      ['10', null],
      ['01', null],
    ])
    expect(sa.transitions).toEqual(va.transitions)
    expect(sa.resetState).toBe(va.resetState)
  })
})
