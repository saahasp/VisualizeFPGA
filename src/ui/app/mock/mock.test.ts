import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../../shared/examples.ts'
import type { Logic } from '../../../shared/types.ts'
import { createMockSimulator } from './mockSim.ts'
import { mockSynthesize } from './mockSynth.ts'

const ex = (name: string) => EXAMPLES.find((e) => e.name === name)!
const num = (bits: Logic[]) => bits.reduce<number>((acc, b, i) => acc + (b === 1 ? 2 ** i : 0), 0)

describe('mock simulator', () => {
  it('counts counter4 up and wraps; rst clears', () => {
    const sim = createMockSimulator(ex('counter4').fixture, 'counter4')
    expect(sim.ports.find((p) => p.name === 'clk')?.isClock).toBe(true)
    expect(sim.ports.find((p) => p.name === 'rst')?.isClock).toBe(false)
    expect(sim.getOutputs().count).toEqual([0, 0, 0, 0])
    for (let i = 1; i <= 17; i++) {
      sim.step()
      expect(num(sim.getOutputs().count), `cycle ${i}`).toBe(i % 16)
    }
    expect(sim.cycle).toBe(17)
    sim.setInput('rst', 1)
    sim.step()
    expect(num(sim.getOutputs().count)).toBe(0)
    sim.setInput('rst', 0)
    sim.step()
    expect(num(sim.getOutputs().count)).toBe(1)
    sim.reset()
    expect(sim.cycle).toBe(0)
    expect(num(sim.getOutputs().count)).toBe(0)
  })

  it('evaluates combinational examples', () => {
    const and = createMockSimulator(ex('and_gate').fixture, 'and_gate')
    expect(and.getOutputs().y).toEqual([0])
    and.setInput('a', 1)
    expect(and.getOutputs().y).toEqual([0])
    and.setInput('b', [1])
    expect(and.getOutputs().y).toEqual([1])

    const fa = createMockSimulator(ex('full_adder').fixture, 'full_adder')
    for (let n = 0; n < 8; n++) {
      fa.setInput('a', n & 1)
      fa.setInput('b', (n >> 1) & 1)
      fa.setInput('cin', (n >> 2) & 1)
      const total = (n & 1) + ((n >> 1) & 1) + ((n >> 2) & 1)
      expect(fa.getOutputs()).toEqual({ sum: [total & 1], cout: [total >> 1] })
    }

    const mux = createMockSimulator(ex('mux2').fixture, 'mux2')
    mux.setInput('a', 1)
    expect(mux.getOutputs().y).toEqual([1])
    mux.setInput('sel', 1)
    expect(mux.getOutputs().y).toEqual([0])
  })

  it('cycles the traffic light after reset', () => {
    const sim = createMockSimulator(ex('traffic_light_fsm').fixture, 'traffic_light_fsm')
    sim.setInput('rst', 1)
    sim.step()
    sim.setInput('rst', 0)
    const seq = [] as string[]
    for (let i = 0; i < 4; i++) {
      const o = sim.getOutputs()
      seq.push(o.green[0] ? 'G' : o.yellow[0] ? 'Y' : o.red[0] ? 'R' : '-')
      sim.step()
    }
    expect(seq.join('')).toBe('GYRG')
  })

  it('wire values cover every port net', () => {
    for (const e of EXAMPLES) {
      const sim = createMockSimulator(e.fixture, e.name)
      const vals = sim.getWireValues()
      for (const p of Object.values(e.fixture.modules[e.name].ports))
        for (const b of p.bits) if (typeof b === 'number') expect(vals.has(b)).toBe(true)
    }
  })
})

describe('mock synthesize', () => {
  it('returns fixtures for examples and errors otherwise', async () => {
    for (const e of EXAMPLES) {
      const r = await mockSynthesize(e.source)
      expect(r.ok && r.top).toBe(e.name)
    }
    const bad = await mockSynthesize('nothing here')
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.errors[0].line).toBe(1)
  })
})
