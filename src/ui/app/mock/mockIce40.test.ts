import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../../shared/examples.ts'
import type { Logic } from '../../../shared/types.ts'
import { createMockIce40Simulator, mockPlaceAndRoute, userSignal } from './mockIce40.ts'

const ex = (name: string) => EXAMPLES.find((e) => e.name === name)!
const num = (bits: Logic[]) => bits.reduce<number>((acc, b, i) => acc + (b === 1 ? 2 ** i : 0), 0)

describe('mock iCE40', () => {
  it('parses placed net names', () => {
    expect(userSignal('count[1]$SB_IO_OUT')).toEqual({ name: 'count', bit: 1 })
    expect(userSignal('clk$SB_IO_IN$glb_clk')).toEqual({ name: 'clk', bit: 0 })
    expect(userSignal('state')).toEqual({ name: 'state', bit: 0 })
  })

  it('place & route returns fixtures for examples, errors otherwise', async () => {
    for (const e of EXAMPLES) {
      const r = await mockPlaceAndRoute(e.source)
      expect(r.ok && r.design).toBe(e.placed)
    }
    const bad = await mockPlaceAndRoute('module x; endmodule')
    expect(bad.ok).toBe(false)
  })

  it('counts counter4 and mirrors count onto the placed IO nets', () => {
    const design = ex('counter4').placed
    const sim = createMockIce40Simulator(design)
    const ioNet = (bit: number) => design.nets.find((n) => n.name === `count[${bit}]$SB_IO_OUT`)!.bit
    for (let i = 1; i <= 5; i++) {
      sim.step()
      expect(num(sim.getOutputs().count)).toBe(i)
      const v = sim.getWireValues()
      expect([0, 1, 2, 3].map((b) => v.get(ioNet(b)))).toEqual([0, 1, 2, 3].map((b) => (i >> b) & 1))
    }
    sim.setInput('rst', 1)
    sim.step()
    expect(num(sim.getOutputs().count)).toBe(0)
    expect(sim.getWireValues().get(design.nets.find((n) => n.name === 'rst$SB_IO_IN')!.bit)).toBe(1)
  })

  it('maps every placed net; unknown internals read x, packer constants are 0/1', () => {
    for (const e of EXAMPLES) {
      const sim = createMockIce40Simulator(e.placed)
      const v = sim.getWireValues()
      for (const n of e.placed.nets) expect(v.has(n.bit), n.name).toBe(true)
      const gnd = e.placed.nets.find((n) => n.name === '$PACKER_GND_NET')
      if (gnd) expect(v.get(gnd.bit)).toBe(0)
      // Every port pin net has a known value after power-up.
      for (const p of Object.values(e.placed.netlist.modules.top.ports))
        for (const b of p.bits) if (typeof b === 'number') expect(v.get(b)).not.toBe('x')
    }
  })

  it('combinational example: and_gate output pin follows inputs', () => {
    const design = ex('and_gate').placed
    const sim = createMockIce40Simulator(design)
    const y = design.netlist.modules.top.ports.y.bits[0] as number
    sim.setInput('a', 1)
    sim.setInput('b', 1)
    expect(sim.getWireValues().get(y)).toBe(1)
    sim.setInput('b', 0)
    expect(sim.getWireValues().get(y)).toBe(0)
  })
})
