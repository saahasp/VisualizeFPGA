import { describe, expect, it } from 'vitest'
import cpu8Source from '../../../tests/stress/cpu8.sv?raw'
import { EXAMPLES } from '../../shared/examples.ts'
import { MAX_TB_CYCLES } from '../../shared/types.ts'
import type { PortInfo, Simulator, TbCommand, TraceRecorder, YosysNetlist } from '../../shared/types.ts'
import { createIce40Simulator, createSimulator } from '../sim/index.ts'
import { synthCore } from '../synth/synthCore.ts'
import { createTraceRecorder } from '../trace/index.ts'
import { parseTestbench, runTestbench, startTestbench } from './index.ts'

const PORTS: PortInfo[] = [
  { name: 'clk', direction: 'input', width: 1, isClock: true },
  { name: 'a', direction: 'input', width: 4, isClock: false },
  { name: 'wide', direction: 'input', width: 40, isClock: false },
  { name: 'Y', direction: 'output', width: 3, isClock: false },
]

const parseOk = (text: string): TbCommand[] => {
  const r = parseTestbench(text, PORTS)
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  return r.commands
}
const errorsOf = (text: string) => {
  const r = parseTestbench(text, PORTS)
  if (r.ok) throw new Error(`expected errors for ${JSON.stringify(text)}`)
  return r.errors
}
/** Value of `set a = <v>` (4-bit port), LSB-first. */
const setA = (v: string) => (parseOk(`set a = ${v}`)[0] as { value: unknown }).value
/** Expected bits of `check Y == <v>` (3-bit output). */
const chkY = (v: string) => (parseOk(`check Y == ${v}`)[0] as { expected: unknown }).expected

const gate = (name: string) => {
  const ex = EXAMPLES.find((e) => e.name === name)!
  const sim = createSimulator(ex.fixture, name)
  return { ex, sim, rec: createTraceRecorder(sim, ex.fixture, name) }
}

describe('parseTestbench: values', () => {
  it('decimal, negative, 0x, 0b, 0o, underscores', () => {
    expect(setA('12')).toEqual([0, 0, 1, 1])
    expect(setA('0')).toEqual([0, 0, 0, 0])
    expect(setA('-3')).toEqual([1, 0, 1, 1]) // 13
    expect(setA('-8')).toEqual([0, 0, 0, 1])
    expect(setA('-1')).toEqual([1, 1, 1, 1])
    expect(setA('0x0C')).toEqual([0, 0, 1, 1])
    expect(setA('0xc')).toEqual([0, 0, 1, 1])
    expect(setA('0b1100')).toEqual([0, 0, 1, 1])
    expect(setA('0b11_00')).toEqual([0, 0, 1, 1])
    expect(setA('0o14')).toEqual([0, 0, 1, 1])
    expect(setA('1_2')).toEqual([0, 0, 1, 1])
    expect(setA('0b0000_1100')).toEqual([0, 0, 1, 1]) // leading zeros fit
  })

  it('sized Verilog literals, zero-extended', () => {
    expect(setA("4'b1100")).toEqual([0, 0, 1, 1])
    expect(setA("4'hC")).toEqual([0, 0, 1, 1])
    expect(setA("4'd12")).toEqual([0, 0, 1, 1])
    expect(setA("2'b11")).toEqual([1, 1, 0, 0])
    expect(setA("'hc")).toEqual([0, 0, 1, 1])
    expect(setA("4'b11_00")).toEqual([0, 0, 1, 1])
  })

  it('x sets every bit to x; wide ports use exact (BigInt) arithmetic', () => {
    expect(setA('x')).toEqual(['x', 'x', 'x', 'x'])
    const v = (parseOk('set wide = 0xFF_0000_0001')[0] as { value: unknown[] }).value
    expect(v.length).toBe(40)
    expect(v.slice(0, 2)).toEqual([1, 0])
    expect(v.slice(32)).toEqual([1, 1, 1, 1, 1, 1, 1, 1])
    const n = (parseOk('set wide = -1')[0] as { value: unknown[] }).value
    expect(n).toEqual(Array(40).fill(1))
  })

  it("x and '?' digits in checks", () => {
    expect(chkY("3'b?0?")).toEqual(['?', 0, '?'])
    expect(chkY("3'b1x0")).toEqual([0, 'x', 1])
    expect(chkY('0b?1')).toEqual([1, '?', 0])
    expect(chkY('x')).toEqual(['x', 'x', 'x'])
    expect(chkY('5')).toEqual([1, 0, 1])
    expect(chkY('-1')).toEqual([1, 1, 1])
  })
})

describe('parseTestbench: commands and syntax', () => {
  it('parses every command, with lines, ;, comments and messages', () => {
    const text = [
      '# header comment',
      'set a = 1; step; step 3   // trailing comment',
      '',
      'reset',
      'check Y == 2 "msg with # and // and ; inside"',
      'expect a != 0b0001 # comment after',
      'check Y==3; set a=2',
      'step 1_000',
    ].join('\n')
    expect(parseOk(text)).toEqual([
      { kind: 'set', line: 2, port: 'a', value: [1, 0, 0, 0] },
      { kind: 'step', line: 2, count: 1 },
      { kind: 'step', line: 2, count: 3 },
      { kind: 'reset', line: 4 },
      {
        kind: 'check',
        line: 5,
        port: 'Y',
        op: '==',
        expected: [0, 1, 0],
        message: 'msg with # and // and ; inside',
      },
      { kind: 'check', line: 6, port: 'a', op: '!=', expected: [1, 0, 0, 0], message: undefined },
      { kind: 'check', line: 7, port: 'Y', op: '==', expected: [1, 1, 0], message: undefined },
      { kind: 'set', line: 7, port: 'a', value: [0, 1, 0, 0] },
      { kind: 'step', line: 8, count: 1000 },
    ])
  })

  it('accepts empty text, blank lines, stray semicolons and CRLF', () => {
    expect(parseOk('')).toEqual([])
    expect(parseOk(';;\n  \n# only\r\nstep\r\n')).toEqual([{ kind: 'step', line: 4, count: 1 }])
  })

  it('string escapes', () => {
    const c = parseOk('check Y == 0 "say \\"hi\\""')[0] as { message: string }
    expect(c.message).toBe('say "hi"')
  })
})

describe('parseTestbench: errors', () => {
  it('unknown port lists the valid ports', () => {
    expect(errorsOf('set b = 1')).toEqual([
      { line: 1, col: 5, message: 'Unknown port "b" (ports: clk, a, wide, Y)' },
    ])
    expect(errorsOf('check y == 1')[0].message).toContain('ports: clk, a, wide, Y') // case-sensitive
  })

  it('set on an output', () => {
    expect(errorsOf('set Y = 1')).toEqual([
      { line: 1, col: 5, message: 'Can\'t set "Y": it is an output (inputs: clk, a, wide)' },
    ])
  })

  it('values that are too wide', () => {
    for (const v of ['16', '0x10', '0b10000', "5'b10000", '-9', "8'd5"]) {
      const [e] = errorsOf(`set a = ${v}`)
      expect(e.col).toBe(9)
      expect(e.message, v).toMatch(/too wide for a/)
    }
    expect(errorsOf("check Y == 4'b?000")[0].message).toMatch(/too wide for Y/)
    expect(errorsOf("set a = 2'd7")[0].message).toMatch(/does not fit in 2 bits/)
  })

  it('bad numbers', () => {
    for (const v of ['12a', '0x', '0xG', '0b102', "4'b12", "4'q1", '1__0', '_1', '1_', '-0x1', '--1']) {
      const [e] = errorsOf(`set a = ${v}`)
      expect(e.message, v).toMatch(/^Bad number/)
      expect(e.col).toBe(9)
    }
  })

  it("x digits and '?' only in checks", () => {
    expect(errorsOf("set a = 4'b1x00")[0].message).toMatch(/only allowed in checks/)
    expect(errorsOf("set a = 4'b1?00")[0].message).toMatch(/only allowed in checks/)
  })

  it('unknown commands (keywords are lowercase)', () => {
    expect(errorsOf('wait 3')).toEqual([
      {
        line: 1,
        col: 1,
        message: 'Unknown command "wait"; expected one of: set, step, reset, check, expect',
      },
    ])
    expect(errorsOf('  SET a = 1')[0]).toMatchObject({ col: 3, message: expect.stringContaining('"set"') })
  })

  it('unterminated string', () => {
    expect(errorsOf('check Y == 1 "oops')).toEqual([
      { line: 1, col: 14, message: 'Unterminated string (missing closing ")' },
    ])
  })

  it('other syntax errors', () => {
    expect(errorsOf('set a 1')[0]).toMatchObject({ col: 7, message: 'Expected "=" after "set a"' })
    expect(errorsOf('set a =')[0]).toMatchObject({ col: 8, message: 'Expected a value for a' })
    expect(errorsOf('set')[0].message).toMatch(/Expected a port name/)
    expect(errorsOf('check Y = 1')[0].message).toMatch(/use "==" to compare/)
    expect(errorsOf('step 0')[0].message).toMatch(/at least 1/)
    expect(errorsOf('step two')[0].message).toMatch(/Expected a cycle count/)
    expect(errorsOf('reset now')[0].message).toMatch(/Unexpected "now"/)
    expect(errorsOf('check Y == 1 "a" "b"')[0].message).toMatch(/after the message/)
  })

  it('reports every error at once, with line numbers', () => {
    const errs = errorsOf(
      ['set a = 1', 'set zz = 1', 'step; bogus', 'set Y = 0; check a == 99', 'step'].join('\n'),
    )
    expect(errs.map((e) => [e.line, e.col])).toEqual([
      [2, 5],
      [3, 7],
      [4, 5],
      [4, 23],
    ])
  })

  it('never throws on junk', () => {
    for (const junk of ['"', '=', '!!', '@@@', "'", "4'", "'b", 'set a = "x"', '\u0000', 'check']) {
      expect(() => parseTestbench(junk, PORTS)).not.toThrow()
      expect(parseTestbench(junk, PORTS).ok).toBe(false)
    }
  })
})

/** Run every example testbench on `sim` and expect every check to pass. */
function expectAllPass(sim: Simulator, rec: TraceRecorder, text: string) {
  const r = runTestbench(text, sim, rec)
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  const failed = r.checks.filter((c) => !c.pass)
  expect(failed, JSON.stringify(failed)).toEqual([])
  expect(r.checks.length).toBeGreaterThan(0)
  return r
}

describe('runTestbench on the examples', () => {
  let total = 0
  for (const ex of EXAMPLES) {
    it(`${ex.name}.tb passes on the gate simulator`, () => {
      const { sim, rec } = gate(ex.name)
      const r = expectAllPass(sim, rec, ex.testbench)
      total += r.checks.length
      expect(r.passed).toBe(r.checks.length)
      expect(r.failed).toBe(0)
      expect(r.samples).toBe(rec.trace.samples.length)
    })

    it(`${ex.name}.tb passes on the iCE40 simulator`, () => {
      const sim = createIce40Simulator(ex.placed)
      const rec = createTraceRecorder(sim, ex.placed.netlist as unknown as YosysNetlist, 'top')
      expectAllPass(sim, rec, ex.testbench)
    })
  }

  it('all example checks ran (96)', () => {
    expect(total).toBe(96)
  })

  it('a wrong check fails with the actual value', () => {
    const { sim, rec } = gate('counter4')
    const r = runTestbench(
      'set rst = 1; step; set rst = 0\nstep 3\ncheck count == 4 "off by one"\ncheck count != 3',
      sim,
      rec,
    )
    if (!r.ok) throw new Error(JSON.stringify(r.errors))
    expect(r.passed).toBe(0)
    expect(r.failed).toBe(2)
    expect(r.checks[0]).toEqual({
      line: 3,
      port: 'count',
      op: '==',
      expected: [0, 0, 1, 0],
      actual: [1, 1, 0, 0],
      pass: false,
      sample: 6,
      cycle: 4,
      message: 'off by one',
    })
  })

  it("'?' bits are ignored, x only matches x", () => {
    const { sim, rec } = gate('sv_alu')
    const r = runTestbench(
      "set op = 0; set a = 3; set b = 4\ncheck y == 4'b?11?\ncheck y == 4'b1???\ncheck y != 4'b0x11\ncheck y == x",
      sim,
      rec,
    )
    if (!r.ok) throw new Error(JSON.stringify(r.errors))
    expect(r.checks.map((c) => c.pass)).toEqual([true, false, true, false])
    // x inputs propagate: an output that is x matches only x.
    const r2 = runTestbench('set a = x\ncheck y == x\ncheck y != 0', sim, rec)
    expect(r2.ok && r2.checks.map((c) => c.pass)).toEqual([true, true])
  })

  it('samples after every set, every cycle of a step, and reset; checks do not sample', () => {
    const { sim, rec } = gate('counter4')
    rec.sample() // stale samples are cleared by the run
    const r = runTestbench(
      'set rst = 0; check count == 0\nstep 3; check count == 3\nreset; check count == 0',
      sim,
      rec,
    )
    if (!r.ok) throw new Error(JSON.stringify(r.errors))
    // reset + set + 3 cycles + reset
    expect(r.samples).toBe(6)
    expect(rec.trace.samples.map((s) => s.cycle)).toEqual([0, 0, 1, 2, 3, 0])
    expect(r.checks.map((c) => [c.sample, c.cycle])).toEqual([
      [1, 0],
      [4, 3],
      [5, 0],
    ])
    expect(r.cycles).toBe(3)
    expect(sim.cycle).toBe(0) // left in the final state
  })

  for (const ex of EXAMPLES) {
    it(`${ex.name}: snapshotAt(check.sample) + restore reproduces check.actual`, () => {
      const { sim, rec } = gate(ex.name)
      const r = expectAllPass(sim, rec, ex.testbench)
      for (const c of [...r.checks].reverse()) {
        sim.restore!(rec.snapshotAt!(c.sample)!)
        expect(sim.getPortValues()[c.port]).toEqual(c.actual)
        expect(sim.cycle).toBe(c.cycle)
        // The trace sample at that index holds the same value.
        const sig = rec.trace.signals.findIndex((s) => s.name === c.port)
        expect(rec.trace.samples[c.sample].values[sig]).toEqual(c.actual)
      }
    })
  }

  it('parse errors: nothing runs', () => {
    const { sim, rec } = gate('counter4')
    rec.sample()
    sim.setInput('rst', 1)
    const r = runTestbench('step 5\nset nope = 1\nchek count == 1', sim, rec)
    expect(r.ok).toBe(false)
    expect(!r.ok && r.errors.map((e) => e.line)).toEqual([2, 3])
    expect(rec.trace.samples.length).toBe(1)
    expect(sim.cycle).toBe(0)
    expect(sim.getPortValues().rst).toEqual([1])
  })

  it(`more than MAX_TB_CYCLES (${MAX_TB_CYCLES}) cycles: error at that line, nothing runs`, () => {
    const { sim, rec } = gate('counter4')
    const r = runTestbench(`step ${MAX_TB_CYCLES - 10}\nstep 10\ncheck count == 0\nstep\nstep`, sim, rec)
    expect(r).toEqual({
      ok: false,
      errors: [{ line: 4, message: expect.stringMatching(/Too many cycles.*100,000/) }],
    })
    expect(rec.trace.samples.length).toBe(0)
    // Exactly the limit is fine.
    const ok = runTestbench(
      `step ${MAX_TB_CYCLES}`,
      sim,
      createTraceRecorder(sim, gate('counter4').ex.fixture, 'counter4', { maxSamples: 10 }),
    )
    expect(ok.ok && ok.cycles).toBe(MAX_TB_CYCLES)
  })

  it('check.sample stays a valid trace index when the recorder drops old samples', () => {
    const { ex, sim } = gate('counter4')
    const rec = createTraceRecorder(sim, ex.fixture, 'counter4', { maxSamples: 5 })
    const r = runTestbench('step 20; check count == 4; step 2; check count == 6', sim, rec)
    if (!r.ok) throw new Error(JSON.stringify(r.errors))
    expect(r.samples).toBe(5)
    expect(r.checks.map((c) => c.sample)).toEqual([2, 4])
    sim.restore!(rec.snapshotAt!(2)!)
    expect(sim.getPortValues().count).toEqual([0, 0, 1, 0])
  })
})

describe('speed', () => {
  it('10,000-step testbench on tests/stress/cpu8.sv', async () => {
    const s = await synthCore(cpu8Source, 'cpu8')
    if (!s.ok) throw new Error(JSON.stringify(s.errors))
    const sim = createSimulator(s.netlist, 'cpu8')
    const rec = createTraceRecorder(sim, s.netlist, 'cpu8')
    const lines = ['set rst = 1; step; set rst = 0']
    for (let i = 0; i < 10_000; i++) lines.push(i % 100 === 0 ? `set in_port = ${i % 256}; step` : 'step')
    lines.push('check pc != x')
    const t0 = performance.now()
    const r = runTestbench(lines.join('\n'), sim, rec)
    const ms = performance.now() - t0
    console.log(`cpu8: 10,000-step testbench ran in ${ms.toFixed(0)} ms`)
    expect(r.ok && r.cycles).toBe(10_001)
    expect(r.ok && r.checks[0].pass).toBe(true)
    expect(ms).toBeLessThan(5000)
  }, 60_000)
})

describe('startTestbench (resumable runs)', () => {
  for (const ex of EXAMPLES)
    it(`${ex.name}: advancing 1 / 3 samples at a time gives the same result and trace as runTestbench`, () => {
      const whole = gate(ex.name)
      const expected = runTestbench(ex.testbench, whole.sim, whole.rec)
      for (const n of [1, 3]) {
        const g = gate(ex.name)
        const seen: number[] = []
        const r = startTestbench(ex.testbench, g.sim, g.rec, { onCheck: (c) => seen.push(c.line) })
        let calls = 0
        while (!r.advance(n)) calls++
        expect(r.done).toBe(true)
        expect(r.result()).toEqual(expected)
        expect(g.rec.trace).toEqual(whole.rec.trace)
        expect(seen).toEqual(expected.ok ? expected.checks.map((c) => c.line) : [])
        if (n === 1) expect(calls).toBeGreaterThan(1)
      }
    })

  it('progress, a stopped run (partial result), and errors that stop before anything ran', () => {
    const g = gate('counter4')
    const r = startTestbench(
      'reset\nset rst = 0\nstep 5\ncheck count == 5\nstep 1000\ncheck count == 0',
      g.sim,
      g.rec,
    )
    expect(r.totalCycles).toBe(1005)
    expect(r.done).toBe(false)
    expect(r.advance(100)).toBe(false)
    expect(r.taken).toBe(100)
    expect(r.line).toBe(5)
    const partial = r.result()
    expect(partial.ok && partial.checks.map((c) => c.pass)).toEqual([true])
    expect(partial.ok && partial.cycles).toBe(r.cycles)
    const bad = startTestbench('frobnicate', g.sim, g.rec)
    expect(bad.done && bad.taken).toBe(0)
    expect(bad.result().ok).toBe(false)
  })
})
