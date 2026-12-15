// Phase 6: direct gate mapping can emit $_XNOR_; it must synthesize, simulate (gate-level, x-exact), agree
// with the placed iCE40 netlist, and be recorded by the trace recorder.
import { describe, expect, it } from 'vitest'
import type { Logic } from '../../shared/types.ts'
import { pnrCore } from '../pnr/pnrCore.ts'
import { synthCore } from '../synth/synthCore.ts'
import { createTraceRecorder } from '../trace/index.ts'
import { createIce40Simulator, createSimulator } from './index.ts'
import { assertLockstep } from './lockstep.testutil.ts'

const toInt = (bits: Logic[]) => bits.reduce<number>((a, b, i) => a | ((b === 1 ? 1 : 0) << i), 0)

/** Equality compare, a register folded with XNOR, and an XNOR reduction (`^~`). */
const XNOR_DESIGN = `module xn (
  input  logic       clk,
  input  logic       rst,
  input  logic [3:0] a,
  input  logic [3:0] b,
  output logic       eq,
  output logic [3:0] q,
  output logic       par
);
  assign eq = &(a ~^ b);
  always_ff @(posedge clk) if (rst) q <= 4'd0; else q <= q ~^ a;
  assign par = ^~ q;
endmodule
`

async function synthOk(source: string) {
  const r = await synthCore(source)
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  return r
}

describe('$_XNOR_', () => {
  it('a ~^ b synthesizes to one $_XNOR_ and simulates, x-exact', async () => {
    const r = await synthOk('module x(input logic a, b, output logic y); assign y = a ~^ b; endmodule')
    expect(Object.values(r.netlist.modules.x.cells).map((c) => c.type)).toEqual(['$_XNOR_'])
    expect(r.log).not.toContain('retried with abc')
    const sim = createSimulator(r.netlist, 'x')
    for (const [a, b, y] of [
      [0, 0, 1],
      [0, 1, 0],
      [1, 0, 0],
      [1, 1, 1],
      ['x', 0, 'x'],
      [1, 'x', 'x'],
    ] as const) {
      sim.setInput('a', [a])
      sim.setInput('b', [b])
      expect(sim.getOutputs().y, `${a}${b}`).toEqual([y])
    }
  })

  it('a sequential XNOR design computes the right values (direct mapping, gates keep src)', async () => {
    const r = await synthOk(XNOR_DESIGN)
    const cells = Object.values(r.netlist.modules.xn.cells)
    expect(cells.filter((c) => c.type === '$_XNOR_').length).toBeGreaterThanOrEqual(4)
    expect(cells.filter((c) => c.attributes?.src).length / cells.length).toBeGreaterThanOrEqual(0.6)
    const sim = createSimulator(r.netlist, 'xn')
    let q = 0
    const xnor4 = (x: number, y: number) => ~(x ^ y) & 0xf
    const parity = (x: number) => [0, 1, 2, 3].reduce((p, i) => p ^ ((x >> i) & 1), 0)
    for (let i = 0; i < 64; i++) {
      const [a, b] = [(i * 7) & 0xf, i % 3 === 0 ? (i * 7) & 0xf : (i * 5) & 0xf]
      sim.setInput('a', a)
      sim.setInput('b', b)
      sim.setInput('rst', i === 20 ? 1 : 0)
      const out = sim.getOutputs()
      expect(out.eq, `eq ${a} ${b}`).toEqual([a === b ? 1 : 0])
      sim.step()
      q = i === 20 ? 0 : xnor4(q, a)
      expect(toInt(sim.getOutputs().q)).toBe(q)
      expect(sim.getOutputs().par).toEqual([parity(q) ^ 1])
    }
  })

  it('gate-level and placed iCE40 simulators agree on the XNOR design', async () => {
    const gates = await synthOk(XNOR_DESIGN)
    const pnr = await pnrCore(XNOR_DESIGN)
    if (!pnr.ok) throw new Error(JSON.stringify(pnr.errors))
    assertLockstep(createSimulator(gates.netlist, gates.top), createIce40Simulator(pnr.design), 4242, 400)
  })

  it('the trace recorder records XNOR outputs and register values', async () => {
    const r = await synthOk(XNOR_DESIGN)
    const sim = createSimulator(r.netlist, r.top)
    const rec = createTraceRecorder(sim, r.netlist, r.top)
    rec.sample()
    sim.setInput('a', 0b0101)
    sim.setInput('b', 0b0101)
    rec.sample()
    sim.step() // q = ~(0 ^ 0101) = 1010
    rec.sample()
    sim.setInput('b', 0)
    rec.sample()
    const { samples, signals } = rec.trace
    const col = (name: string) => signals.findIndex((s) => s.name === name)
    expect(samples.map((s) => s.values[col('eq')][0])).toEqual([1, 1, 1, 0])
    expect(samples.map((s) => toInt(s.values[col('q')]))).toEqual([0, 0, 0b1010, 0b1010])
    expect(samples.map((s) => s.values[col('par')][0])).toEqual([1, 1, 1, 1])
    expect(rec.toVcd()).toContain('$var wire 1')
  })
})
