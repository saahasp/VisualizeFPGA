// Regression tests against independent pure-JS reference models (the audit's arithmetic and pipeline
// checks), run on BOTH simulators. Unlike the gate-vs-iCE40 lockstep tests these don't trust either
// backend: every output is checked against an expectation computed in JavaScript.
import { beforeAll, describe, expect, it } from 'vitest'
import mult8Source from '../stress/mult8.sv?raw'
import { pnrCore } from '../../src/engine/pnr/pnrCore.ts'
import { createIce40Simulator, createSimulator } from '../../src/engine/sim/index.ts'
import { synthCore } from '../../src/engine/synth/synthCore.ts'
import { EXAMPLES } from '../../src/shared/examples.ts'
import type { Logic, Simulator } from '../../src/shared/types.ts'
import { PIPE_SOURCE, SIGNED_MULT_SOURCE } from './designs.ts'

/** LSB-first Logic[] -> number; NaN if any bit is x (so it never equals an expectation). */
const num = (bits: readonly Logic[]) => bits.reduceRight<number>((a, b) => (b === 'x' ? NaN : a * 2 + b), 0)

async function both(source: string, top: string): Promise<[string, Simulator][]> {
  const [syn, pnr] = await Promise.all([synthCore(source, top), pnrCore(source, top)])
  if (!syn.ok || !pnr.ok) throw new Error(JSON.stringify([syn.ok || syn.errors, pnr.ok || pnr.errors]))
  return [
    ['gate', createSimulator(syn.netlist, top)],
    ['iCE40', createIce40Simulator(pnr.design)],
  ]
}

describe('reference: unsigned 8x8 multiply (tests/stress/mult8.sv), all 65,536 pairs', () => {
  let sims: [string, Simulator][]
  beforeAll(async () => {
    sims = await both(mult8Source, 'mult8')
  })
  it('both simulators: p == a * b for every a, b', () => {
    for (const [name, sim] of sims) {
      let bad = 0
      let first = ''
      for (let a = 0; a < 256; a++) {
        sim.setInput('a', a)
        for (let b = 0; b < 256; b++) {
          sim.setInput('b', b)
          const p = num(sim.getOutputs().p)
          if (p !== a * b && bad++ === 0) first = `${a}*${b}=${p}`
        }
      }
      expect(bad, `${name}: first ${first}`).toBe(0)
    }
  })
})

describe('reference: signed 4x4 multiply, all 256 pairs', () => {
  let sims: [string, Simulator][]
  beforeAll(async () => {
    sims = await both(SIGNED_MULT_SOURCE, 'smul4')
  })
  it('both simulators: y == a * b in two’s complement', () => {
    const s4 = (x: number) => (x >= 8 ? x - 16 : x)
    for (const [name, sim] of sims) {
      for (let a = 0; a < 16; a++) {
        sim.setInput('a', a)
        for (let b = 0; b < 16; b++) {
          sim.setInput('b', b)
          expect(num(sim.getOutputs().y), `${name}: ${s4(a)}*${s4(b)}`).toBe((s4(a) * s4(b)) & 0xff)
        }
      }
    }
  })
})

describe('reference: GCD example (subtraction FSMD) vs the remainder algorithm, a, b in 1..15', () => {
  const ex = EXAMPLES.find((e) => e.name === 'gcd')!
  const sims: [string, Simulator][] = [
    ['gate', createSimulator(ex.fixture, ex.name)],
    ['iCE40', createIce40Simulator(ex.placed)],
  ]
  const gcd = (x: number, y: number): number => (y === 0 ? x : gcd(y, x % y))

  it('both simulators: done within 20 cycles of start, result == gcd(a, b)', () => {
    for (const [name, sim] of sims) {
      let maxSteps = 0
      for (let a = 1; a <= 15; a++) {
        for (let b = 1; b <= 15; b++) {
          sim.reset()
          sim.setInput('rst', 1)
          sim.step()
          sim.setInput('rst', 0)
          sim.setInput('a_in', a)
          sim.setInput('b_in', b)
          sim.setInput('start', 1)
          sim.step()
          sim.setInput('start', 0)
          let steps = 1
          while (num(sim.getOutputs().done) !== 1 && steps < 20) {
            sim.step()
            steps++
          }
          maxSteps = Math.max(maxSteps, steps)
          expect(num(sim.getOutputs().done), `${name}: gcd(${a}, ${b}) never finished`).toBe(1)
          expect(num(sim.getOutputs().result), `${name}: gcd(${a}, ${b})`).toBe(gcd(a, b))
        }
      }
      // Slowest case is gcd(15, 1) / gcd(1, 15): 14 subtractions + compare + start.
      expect(maxSteps, name).toBe(16)
    }
  })
})

describe('reference: one-stage ready/valid pipe register, 10,000 cycles', () => {
  let sims: [string, Simulator][]
  beforeAll(async () => {
    sims = await both(PIPE_SOURCE, 'pipe')
  })
  it('both simulators match an occupancy/data model, with stalls and periodic resets', () => {
    for (const [name, sim] of sims) {
      sim.reset()
      let seed = 333
      const rand = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0)
      let full = 0
      let q = 0
      let accepted = 0
      for (let n = 0; n < 10_000; n++) {
        const u = rand()
        const rst = n % 113 === 0 ? 1 : 0
        const valid = u >>> 31
        const ready = (u >>> 30) & 1
        const d = (u >>> 12) & 255
        sim.setInput('rst', rst)
        sim.setInput('valid', valid)
        sim.setInput('ready', ready)
        sim.setInput('d', d)
        const accept = !full || ready ? 1 : 0
        const out = () => sim.getOutputs()
        if (num(out().accept) !== accept)
          expect(num(out().accept), `${name}: accept, cycle ${n}`).toBe(accept)
        if (rst) full = q = 0
        else if (accept) {
          full = valid
          if (valid) {
            q = d
            accepted++
          }
        }
        sim.step()
        if (num(out().full) !== full || num(out().q) !== q)
          expect([num(out().full), num(out().q)], `${name}: full/q after cycle ${n}`).toEqual([full, q])
      }
      expect(accepted, 'the stimulus actually moves data').toBeGreaterThan(3000)
    }
  })
})
