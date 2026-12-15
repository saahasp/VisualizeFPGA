import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import type { Logic, YosysNetlist } from '../../shared/types.ts'
import { createSimulator } from '../sim/index.ts'
import { createTraceRecorder } from './index.ts'
import { vcdId } from './recorder.ts'

const example = (name: string) => EXAMPLES.find((e) => e.name === name)!
const setup = (name: string, opts?: { maxSamples?: number }) => {
  const ex = example(name)
  const sim = createSimulator(ex.fixture, name)
  return { sim, rec: createTraceRecorder(sim, ex.fixture, name, opts) }
}
const toInt = (bits: Logic[]) => bits.reduce<number>((a, b, i) => a | ((b === 1 ? 1 : 0) << i), 0)

/** Minimal line-based VCD reader: checks structure and returns value changes per timestep. */
function parseVcd(text: string) {
  const lines = text.trimEnd().split('\n')
  const vars = new Map<string, { width: number; name: string }>()
  let i = 0
  let scopes = 0
  for (; i < lines.length && lines[i] !== '$enddefinitions $end'; i++) {
    const l = lines[i]
    expect(l, `header line ${i}`).toMatch(
      /^\$(version|comment|timescale|scope|var|upscope) .*\$end$|^\$upscope \$end$/,
    )
    if (l.startsWith('$scope')) scopes++
    if (l.startsWith('$upscope')) scopes--
    const v = /^\$var wire (\d+) (\S+) (\S+)(?: \[(\d+):0\])? \$end$/.exec(l)
    if (v) {
      expect(vars.has(v[2]), `duplicate id ${v[2]}`).toBe(false)
      if (Number(v[1]) > 1) expect(Number(v[4])).toBe(Number(v[1]) - 1)
      vars.set(v[2], { width: Number(v[1]), name: v[3] })
    }
  }
  expect(lines[i]).toBe('$enddefinitions $end')
  expect(scopes).toBe(0)
  const steps: { t: number; changes: Map<string, string> }[] = []
  let inDump = false
  for (i++; i < lines.length; i++) {
    const l = lines[i]
    if (l.startsWith('#')) {
      const t = Number(l.slice(1))
      expect(Number.isInteger(t)).toBe(true)
      if (steps.length) expect(t).toBeGreaterThan(steps[steps.length - 1].t)
      steps.push({ t, changes: new Map() })
    } else if (l === '$dumpvars') inDump = true
    else if (l === '$end') {
      expect(inDump).toBe(true)
      inDump = false
    } else {
      const m = /^([01x])(\S+)$/.exec(l) ?? /^b([01x]+) (\S+)$/.exec(l)
      expect(m, `value line "${l}"`).not.toBeNull()
      const v = vars.get(m![2])
      expect(v, `unknown id in "${l}"`).toBeDefined()
      expect(m![1].length).toBe(v!.width)
      steps[steps.length - 1].changes.set(v!.name, m![1])
    }
  }
  return { vars, steps }
}

describe('trace recorder', () => {
  it('records every port (declaration order) and every user-named wire', () => {
    expect(setup('counter4').rec.trace.signals.map((s) => [s.name, s.width, s.kind])).toEqual([
      ['clk', 1, 'input'],
      ['rst', 1, 'input'],
      ['count', 4, 'output'],
    ])
    const gcd = setup('gcd').rec.trace.signals.map((s) => `${s.name}:${s.kind}`)
    expect(gcd).toEqual([
      'clk:input',
      'rst:input',
      'start:input',
      'a_in:input',
      'b_in:input',
      'result:output',
      'done:output',
      ...['a', 'b', 'state'].map((n) => `${n}:internal`),
    ])
  })

  it('samples values and cycles for a known counter4 sequence', () => {
    const { sim, rec } = setup('counter4')
    expect(rec.trace.samples).toEqual([])
    rec.sample() // power-up
    for (let i = 0; i < 3; i++) {
      sim.step()
      rec.sample()
    }
    sim.setInput('rst', 1)
    rec.sample()
    sim.step()
    rec.sample()
    const { samples, signals } = rec.trace
    const col = (name: string) => signals.findIndex((s) => s.name === name)
    expect(samples.map((s) => s.cycle)).toEqual([0, 1, 2, 3, 3, 4])
    expect(samples.map((s) => toInt(s.values[col('count')]))).toEqual([0, 1, 2, 3, 3, 0])
    expect(samples.map((s) => s.values[col('rst')][0])).toEqual([0, 0, 0, 0, 1, 1])
    expect(samples.every((s) => s.values[col('clk')][0] === 0)).toBe(true) // sampled after each full step
  })

  it('returns a new trace object after every sample() and clear()', () => {
    const { rec } = setup('counter4')
    const t0 = rec.trace
    rec.sample()
    const t1 = rec.trace
    expect(t1).not.toBe(t0)
    expect(t1.samples).not.toBe(t0.samples)
    expect(t0.samples).toHaveLength(0) // old snapshots are not mutated
    rec.clear()
    expect(rec.trace).not.toBe(t1)
    expect(rec.trace.samples).toHaveLength(0)
    expect(t1.samples).toHaveLength(1)
  })

  it('keeps only the newest maxSamples', () => {
    const { sim, rec } = setup('counter4', { maxSamples: 5 })
    rec.sample()
    for (let i = 0; i < 9; i++) {
      sim.step()
      rec.sample()
    }
    expect(rec.trace.samples.map((s) => s.cycle)).toEqual([5, 6, 7, 8, 9])
  })

  it('reads constants in bit lists as their value', () => {
    const net: YosysNetlist = {
      creator: 'test',
      modules: {
        t: {
          attributes: {},
          ports: {
            a: { direction: 'input', bits: [2] },
            y: { direction: 'output', bits: [2, '1', '0', 'x'] },
          },
          cells: {},
          netnames: {},
        },
      },
    }
    const sim = createSimulator(net, 't')
    const rec = createTraceRecorder(sim, net, 't')
    sim.setInput('a', 1)
    rec.sample()
    expect(rec.trace.samples[0].values[1]).toEqual([1, 1, 0, 'x'])
  })

  it('exports a short counter4 run as VCD', () => {
    const { sim, rec } = setup('counter4')
    rec.sample()
    sim.step()
    rec.sample()
    sim.step()
    rec.sample()
    sim.setInput('rst', 1)
    rec.sample()
    rec.sample() // no change: no timestep emitted
    sim.step()
    rec.sample()
    const vcd = rec.toVcd()
    expect(vcd).toMatchInlineSnapshot(`
      "$version FPGA Visualizer $end
      $comment time = sample index (one sample per simulator action) $end
      $timescale 1ns $end
      $scope module counter4 $end
      $var wire 1 ! clk $end
      $var wire 1 " rst $end
      $var wire 4 # count [3:0] $end
      $upscope $end
      $enddefinitions $end
      #0
      $dumpvars
      0!
      0"
      b0000 #
      $end
      #1
      b0001 #
      #2
      b0010 #
      #3
      1"
      #5
      b0000 #
      "
    `)
    const { vars, steps } = parseVcd(vcd)
    expect([...vars.values()].map((v) => v.name)).toEqual(['clk', 'rst', 'count'])
    expect(steps.map((s) => s.t)).toEqual([0, 1, 2, 3, 5])
    expect(steps[0].changes.size).toBe(3) // full dump first
    expect(steps.map((s) => s.changes.get('count'))).toEqual(['0000', '0001', '0010', undefined, '0000'])
  })

  it('VCD of a design with x values and internal wires parses', () => {
    const { sim, rec } = setup('gcd')
    rec.sample()
    sim.setInput('a_in', ['x', 0, 1, 0])
    rec.sample()
    for (let i = 0; i < 20; i++) {
      sim.setInput('start', i % 7 === 1 ? 1 : 0)
      sim.setInput('b_in', i % 16)
      rec.sample()
      sim.step()
      rec.sample()
    }
    const { vars, steps } = parseVcd(rec.toVcd())
    expect(vars.size).toBe(rec.trace.signals.length)
    expect(steps[1].changes.get('a_in')).toBe('010x')
  })

  it('VCD ids are unique and printable', () => {
    const ids = Array.from({ length: 10_000 }, (_, i) => vcdId(i))
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[!-~]+$/)
  })
})
