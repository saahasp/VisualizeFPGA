// Audit findings 1 and 5: step() pulses exactly the clock bits (not every bit of a port that contains
// one), and flip-flops with an unrecognized (e.g. gated) clock are reported, for both simulators.
import { describe, expect, it } from 'vitest'
import type { Simulator } from '../../shared/types.ts'
import { pnrCore } from '../pnr/pnrCore.ts'
import { synthCore } from '../synth/synthCore.ts'
import { createIce40Simulator, createSimulator } from './index.ts'

async function both(source: string): Promise<[string, Simulator][]> {
  const g = await synthCore(source)
  if (!g.ok) throw new Error(JSON.stringify(g.errors))
  const p = await pnrCore(source)
  if (!p.ok) throw new Error(JSON.stringify(p.errors))
  return [
    ['gate-level', createSimulator(g.netlist, g.top)],
    ['iCE40', createIce40Simulator(p.design)],
  ]
}

const MIXED_POS = `module audit(input [1:0] p, output reg q);
  always @(posedge p[0]) q <= p[1];
endmodule`

const MIXED_NEG = `module auditn(input [1:0] p, output reg q);
  always @(negedge p[0]) q <= p[1];
endmodule`

const GATED = `module gated(input clk, en, d, output reg q);
  always @(posedge (clk & en)) q <= d;
endmodule`

const FLOP = `module flop(input clk, d, output reg q);
  always @(posedge clk) q <= d;
endmodule`

describe('bit-level clocks', () => {
  for (const [label, src] of [
    ['posedge p[0]', MIXED_POS],
    ['negedge p[0]', MIXED_NEG],
  ]) {
    it(`${label}: Step pulses only p[0], never the data bit p[1]`, async () => {
      for (const [name, sim] of await both(src)) {
        const p = sim.ports.find((x) => x.name === 'p')!
        expect(p.isClock, name).toBe(true)
        expect(p.clockBits, name).toEqual([0])
        expect(sim.unclockedFlops, name).toBe(0)

        sim.step()
        expect(sim.getOutputs().q, `${name} p=00`).toEqual([0])
        expect(sim.getPortValues().p, `${name} p=00`).toEqual([0, 0])

        sim.setInput('p', 0b10)
        sim.step()
        expect(sim.getOutputs().q, `${name} p=10`).toEqual([1])
        expect(sim.getPortValues().p, `${name} p=10`).toEqual([0, 1])

        sim.setInput('p', 0b00)
        sim.step()
        expect(sim.getOutputs().q, `${name} back to p=00`).toEqual([0])
        expect(sim.cycle, name).toBe(3)
      }
    })
  }

  it('a plain clock port: clockBits = [0], data ports have none', async () => {
    for (const [name, sim] of await both(FLOP)) {
      expect(
        sim.ports.map((x) => [x.name, x.isClock, x.clockBits]),
        name,
      ).toEqual([
        ['clk', true, [0]],
        ['d', false, []],
        ['q', false, []],
      ])
      expect(sim.unclockedFlops, name).toBe(0)
      sim.setInput('d', 1)
      sim.step()
      expect(sim.getOutputs().q, name).toEqual([1])
    }
  })
})

describe('unrecognized (gated) clocks', () => {
  it('posedge (clk & en): no clock bit, the flop is reported as unclocked, manual driving works', async () => {
    for (const [name, sim] of await both(GATED)) {
      expect(
        sim.ports.some((x) => x.isClock || x.clockBits?.length),
        name,
      ).toBe(false)
      expect(sim.unclockedFlops, name).toBe(1)
      sim.setInput('en', 1)
      sim.setInput('d', 1)
      sim.step() // only advances the cycle counter
      expect(sim.cycle, name).toBe(1)
      expect(sim.getOutputs().q, name).toEqual([0])
      sim.setInput('clk', 1) // a manual rising edge captures d
      expect(sim.getOutputs().q, name).toEqual([1])
    }
  })
})
