// Tests of the differential harness itself: stimulus, testbench text, output parsing, and (with Icarus)
// that a deliberately wrong design is caught.
import { describe, expect, it } from 'vitest'
import { createSimulator } from '../../src/engine/sim/index.ts'
import { EXAMPLES } from '../../src/shared/examples.ts'
import type { PortInfo } from '../../src/shared/types.ts'
import {
  firstCompared,
  firstMismatch,
  fmt,
  makeStimulus,
  makeTestbench,
  parseIcarus,
  runOurs,
} from './harness.ts'
import { hasIcarus, runIcarus } from './icarus.ts'

const port = (name: string, direction: 'input' | 'output', width: number, isClock = false): PortInfo => ({
  name,
  direction,
  width,
  isClock,
})

describe('makeStimulus', () => {
  const ports = [
    port('clk', 'input', 1, true),
    port('rst', 'input', 1),
    port('d', 'input', 8),
    port('q', 'output', 8),
  ]
  const spec = {
    clock: { port: 'clk', bit: 0 },
    reset: { port: 'rst', active: 1 as const },
    warmup: 1,
    cycles: 50,
    seed: 1,
  }

  it('is deterministic, starts in reset with other inputs 0, and never sets the clock bit', () => {
    const a = makeStimulus(ports, spec)
    expect(makeStimulus(ports, spec)).toEqual(a)
    expect(a[0]).toEqual({ clk: 0, rst: 1, d: 0 })
    expect(a.every((v) => v.clk === 0 && v.d >= 0 && v.d < 256)).toBe(true)
    expect(new Set(a.map((v) => v.d)).size).toBeGreaterThan(20)
    expect(a.filter((v) => v.rst === 1).length).toBeLessThan(10)
  })

  it('clears only the clock bit of a packed clock port', () => {
    const p = [port('p', 'input', 2, true), port('q', 'output', 1)]
    const s = makeStimulus(p, { clock: { port: 'p', bit: 0 }, warmup: 1, cycles: 100, seed: 2 })
    expect(new Set(s.map((v) => v.p))).toEqual(new Set([0, 2]))
  })
})

describe('makeTestbench', () => {
  it('drives inputs, pulses the clock 1 -> 0, and $displays outputs before and after each pulse', () => {
    const ports = [port('clk', 'input', 1, true), port('rst', 'input', 1), port('count', 'output', 4)]
    const tb = makeTestbench(
      'counter4',
      ports,
      [
        { clk: 0, rst: 1 },
        { clk: 0, rst: 0 },
      ],
      { port: 'clk', bit: 0 },
    )
    expect(tb).toBe(`\`timescale 1ns/1ns
module tb;
  logic tb_clk = '0;
  logic tb_rst = '0;
  wire [3:0] tb_count;
  counter4 dut (.clk(tb_clk), .rst(tb_rst), .count(tb_count));
  initial begin
    #1;
    // cycle 0
    tb_rst = 1'd1;
    #1;
    $display("S %b", tb_count);
    tb_clk = 1'b1; #1;
    tb_clk = 1'b0; #1;
    $display("S %b", tb_count);
    // cycle 1
    tb_rst = 1'd0;
    #1;
    $display("S %b", tb_count);
    tb_clk = 1'b1; #1;
    tb_clk = 1'b0; #1;
    $display("S %b", tb_count);
    $finish;
  end
endmodule
`)
  })

  it('pulses only the clock bit of a packed clock and samples once per cycle without a clock', () => {
    const packed = makeTestbench('m', [port('p', 'input', 2, true), port('q', 'output', 1)], [{ p: 2 }], {
      port: 'p',
      bit: 0,
    })
    expect(packed).toContain("    tb_p = 2'd2;\n    #1;\n")
    expect(packed).toContain("    tb_p[0] = 1'b1; #1;\n    tb_p[0] = 1'b0; #1;\n")
    const comb = makeTestbench('m', [port('a', 'input', 1), port('y', 'output', 1)], [{ a: 1 }], undefined)
    expect(comb.match(/\$display/g)).toHaveLength(1)
    expect(comb).not.toContain("1'b1; #1;")
  })
})

describe('output handling', () => {
  it('formats MSB first, parses only S lines, folds z into x', () => {
    expect(fmt([1, 0, 'x', 0])).toBe('0x01')
    expect(parseIcarus('VCD info\nS 0x01 1\nS zZ10 X\ntb.sv:9: $finish called\n')).toEqual([
      '0x01 1',
      'xx10 x',
    ])
  })

  it('reports the first mismatch at or after the warm-up, with cycle and phase', () => {
    const stim = [{ d: 0 }, { d: 1 }, { d: 2 }]
    const from = firstCompared(1, true)
    expect(from).toBe(2)
    expect(
      firstMismatch(['x', '0', '0', '1', '1', '0'], ['0', '0', '0', '1', '1', '0'], from, stim, true),
    ).toBe(undefined)
    const msg = firstMismatch(
      ['x', '0', '0', '1', '1', '0'],
      ['0', '0', '0', '1', '1', '1'],
      from,
      stim,
      true,
    )
    expect(msg).toMatch(/^cycle 2 \(after the clock pulse\): 0 vs 1/)
  })
})

describe.skipIf(!hasIcarus())('harness sensitivity (Icarus Verilog)', () => {
  const ex = EXAMPLES.find((e) => e.name === 'counter4')!
  const sim = createSimulator(ex.fixture, ex.name)
  const clock = { port: 'clk', bit: 0 }
  const stim = makeStimulus(sim.ports, {
    clock,
    reset: { port: 'rst', active: 1 },
    warmup: 1,
    cycles: 40,
    seed: 3,
  })
  const ours = runOurs(sim, stim, clock, 'step')

  it('agrees with the real RTL', () => {
    const iv = runIcarus(ex.source, makeTestbench(ex.name, sim.ports, stim, clock))
    expect(iv[0]).toBe('xxxx') // Icarus powers up at X: why the reset cycle is never compared
    expect(firstMismatch(ours, iv, firstCompared(1, true), stim, true)).toBeUndefined()
  })

  it('catches a mutated RTL (count + 2)', () => {
    const mutant = ex.source.replace("count + 4'd1", "count + 4'd2")
    expect(mutant).not.toBe(ex.source)
    const iv = runIcarus(mutant, makeTestbench(ex.name, sim.ports, stim, clock))
    expect(firstMismatch(ours, iv, firstCompared(1, true), stim, true)).toMatch(
      /^cycle \d+ \(after the clock pulse\)/,
    )
  })
})
