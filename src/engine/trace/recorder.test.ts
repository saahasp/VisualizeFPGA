import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import type { Bit, Logic, Simulator, YosysCell, YosysNetlist } from '../../shared/types.ts'
import { rng } from '../sim/lockstep.testutil.ts'
import { createSimulator } from '../sim/index.ts'
import { createTraceRecorder } from './index.ts'
import { createSampleStore, vcdId } from './recorder.ts'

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
      $comment Synthetic time: the simulator is cycle-based, not timed. Each sample (one per Step or input change) spans 2 time units starting at 2 * sample index. In a Step sample the clock is driven high at 2t and low at 2t+1, as Step does; values that settle on the falling edge change at 2t+1, all others at 2t. $end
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
      #2
      1!
      b0001 #
      #3
      0!
      #4
      1!
      b0010 #
      #5
      0!
      #6
      1"
      #10
      1!
      b0000 #
      #11
      0!
      "
    `)
    const { vars, steps } = parseVcd(vcd)
    expect([...vars.values()].map((v) => v.name)).toEqual(['clk', 'rst', 'count'])
    // Sample t spans [2t, 2t+2): each Step rises at 2t (count changes there) and falls at 2t+1.
    expect(steps.map((s) => s.t)).toEqual([0, 2, 3, 4, 5, 6, 10, 11])
    expect(steps[0].changes.size).toBe(3) // full dump first
    expect(steps.map((s) => s.changes.get('clk'))).toEqual(['0', '1', '0', '1', '0', undefined, '1', '0'])
    expect(steps.map((s) => s.changes.get('count'))).toEqual([
      '0000',
      '0001',
      undefined,
      '0010',
      undefined,
      undefined,
      '0000',
      undefined,
    ])
    expect(vcd).toMatch(/\$comment Synthetic time: .*2 time units.* \$end/)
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

/**
 * A posedge and a negedge toggle register in one design (negedge = $_DFF_P_ behind a $_NOT_, as
 * dfflegalize emits it). clk = 2, nclk = 7, qp = 5, qn = 6, both = qp ^ qn = 8, en (unused input) = 3.
 */
function mixedEdgeNetlist(): YosysNetlist {
  const cell = (type: YosysCell['type'], conns: Record<string, Bit>): YosysCell => ({
    hide_name: 1,
    type,
    parameters: {},
    attributes: {},
    port_directions: Object.fromEntries(
      Object.keys(conns).map((p) => [p, p === 'Y' || p === 'Q' ? 'output' : 'input']),
    ),
    connections: Object.fromEntries(Object.entries(conns).map(([p, b]) => [p, [b]])),
  })
  return {
    creator: 'test',
    modules: {
      mixed: {
        attributes: {},
        ports: {
          clk: { direction: 'input', bits: [2] },
          en: { direction: 'input', bits: [3] },
          qp: { direction: 'output', bits: [5] },
          qn: { direction: 'output', bits: [6] },
        },
        cells: {
          ninv: cell('$_NOT_', { A: 2, Y: 7 }),
          ffp: cell('$_DFF_P_', { C: 2, D: 9, Q: 5 }),
          tp: cell('$_NOT_', { A: 5, Y: 9 }),
          ffn: cell('$_DFF_P_', { C: 7, D: 10, Q: 6 }),
          tn: cell('$_NOT_', { A: 6, Y: 10 }),
          x: cell('$_XOR_', { A: 5, B: 6, Y: 8 }),
        },
        netnames: {
          nclk: { hide_name: 0, bits: [7], attributes: {} },
          both: { hide_name: 0, bits: [8], attributes: {} },
        },
      },
    },
  }
}

describe('trace recorder: clock edges (finding 3)', () => {
  const mixed = () => {
    const net = mixedEdgeNetlist()
    const sim = createSimulator(net, 'mixed')
    return { sim, rec: createTraceRecorder(sim, net, 'mixed') }
  }

  it('marks clock inputs with their active edge and falling-edge signals with stepPhase', () => {
    const sig = (name: string) => mixed().rec.trace.signals.find((s) => s.name === name)!
    expect(sig('clk').clock).toBe('both')
    expect(sig('en').clock).toBeUndefined()
    expect(sig('qp').stepPhase).toBeUndefined() // posedge register
    expect(sig('qn').stepPhase).toBe('fall') // negedge register
    expect(sig('nclk').stepPhase).toBe('fall') // reads the clock
    expect(sig('both').stepPhase).toBe('fall') // depends on the negedge register
    const posOnly = setup('counter4').rec.trace.signals
    expect(posOnly.map((s) => [s.name, s.clock, s.stepPhase])).toEqual([
      ['clk', 'posedge', undefined],
      ['rst', undefined, undefined],
      ['count', undefined, undefined],
    ])
  })

  it('a negedge-only design reports negedge', () => {
    const net = mixedEdgeNetlist()
    const m = net.modules.mixed
    delete m.cells.ffp
    const sim = createSimulator(net, 'mixed')
    expect(createTraceRecorder(sim, net, 'mixed').trace.signals[0].clock).toBe('negedge')
  })

  it('VCD shows real clock edges: posedge register changes on the rise, negedge register on the fall', () => {
    const { sim, rec } = mixed()
    rec.sample() // #0
    sim.step()
    rec.sample() // sample 1: rise at #2, fall at #3
    sim.setInput('en', 1)
    rec.sample() // sample 2: input change at #4
    sim.step()
    rec.sample() // sample 3: rise at #6, fall at #7
    const { steps } = parseVcd(rec.toVcd())
    const at = (t: number) => Object.fromEntries(steps.find((s) => s.t === t)?.changes ?? [])
    expect(steps.map((s) => s.t)).toEqual([0, 2, 3, 4, 6, 7])
    expect(at(0)).toMatchObject({ clk: '0', qp: '0', qn: '0', both: '0', nclk: '1' })
    expect(at(2)).toEqual({ clk: '1', qp: '1' })
    expect(at(3)).toEqual({ clk: '0', qn: '1' })
    expect(at(4)).toEqual({ en: '1' })
    expect(at(6)).toEqual({ clk: '1', qp: '0' })
    expect(at(7)).toEqual({ clk: '0', qn: '0' })
    // nclk / both end each Step where they started, so the final values carry no change.
    expect(rec.trace.samples.map((s) => s.values[0][0])).toEqual([0, 0, 0, 0]) // clk itself is sampled low
  })
})

describe('trace recorder: snapshots and rewinding (Phase 8)', () => {
  /** Seeded random actions on any example; returns a function that applies action i. */
  const actionsFor = (sim: Simulator, seed: number, count: number) => {
    const inputs = sim.ports.filter((p) => p.direction === 'input' && !p.isClock)
    const rand = rng(seed)
    return Array.from({ length: count }, () => {
      const r = rand()
      if (r < 0.03) return (s: Simulator) => s.reset()
      if (r < 0.5 || inputs.length === 0) return (s: Simulator) => s.step()
      const p = inputs[Math.floor(rand() * inputs.length)]
      const v = Math.floor(rand() * 2 ** p.width)
      return (s: Simulator) => s.setInput(p.name, v)
    })
  }
  /** Fresh simulator + recorder; sample at power-up and after every action. */
  const run = (name: string, actions: ((s: Simulator) => void)[]) => {
    const { sim, rec } = setup(name)
    rec.sample()
    for (const a of actions) {
      a(sim)
      rec.sample()
    }
    return { sim, rec }
  }

  EXAMPLES.forEach((ex, i) => {
    it(`${ex.name}: rewind + continue gives the same trace and VCD as a fresh run`, () => {
      const probe = createSimulator(ex.fixture, ex.name)
      const first = actionsFor(probe, 500 + i, 120)
      const rand = rng(600 + i)
      const { sim, rec } = run(ex.name, first)
      for (let trial = 0; trial < 3; trial++) {
        const k = Math.floor(rand() * rec.trace.samples.length)
        const more = actionsFor(probe, 700 + 10 * i + trial, 60)
        const kept = rec.trace.samples.slice(0, k + 1)
        sim.restore!(rec.snapshotAt!(k)!)
        rec.truncate!(k)
        expect(rec.trace.samples).toEqual(kept)
        for (const a of more) {
          a(sim)
          rec.sample()
        }
        // The fresh run takes the actions that led to the current trace, in order.
        const fresh = run(ex.name, [...first.slice(0, k), ...more])
        expect(rec.trace.samples).toEqual(fresh.rec.trace.samples)
        expect(rec.toVcd()).toBe(fresh.rec.toVcd())
        first.splice(k, first.length - k, ...more)
      }
    })
  })

  it('snapshotAt matches each sample; out of range is undefined', () => {
    const { sim, rec } = setup('counter4')
    rec.sample()
    for (let i = 0; i < 5; i++) {
      sim.step()
      rec.sample()
    }
    expect(rec.snapshotAt!(3)!.cycle).toBe(3)
    sim.restore!(rec.snapshotAt!(3)!)
    expect(toInt(sim.getOutputs().count)).toBe(3)
    for (const bad of [-1, 6, 1.5, NaN]) expect(rec.snapshotAt!(bad)).toBeUndefined()
  })

  it('truncate returns a new trace object and keeps the VCD consistent', () => {
    const { sim, rec } = setup('counter4')
    rec.sample()
    for (let i = 0; i < 6; i++) {
      sim.step()
      rec.sample()
    }
    const before = rec.trace
    rec.truncate!(2)
    expect(rec.trace).not.toBe(before)
    expect(rec.trace.samples.map((s) => s.cycle)).toEqual([0, 1, 2])
    expect(before.samples).toHaveLength(7) // old trace untouched
    expect(parseVcd(rec.toVcd()).steps.at(-1)!.t).toBe(5) // sample 2's falling edge
    rec.truncate!(10) // past the end: keeps everything
    expect(rec.trace.samples).toHaveLength(3)
    expect(rec.snapshotAt!(3)).toBeUndefined()
    rec.truncate!(-1) // before the first sample: empty
    expect(rec.trace.samples).toHaveLength(0)
    expect(rec.snapshotAt!(0)).toBeUndefined()
  })

  it('maxSamples drops the oldest snapshots with their samples; clear() drops all', () => {
    const { sim, rec } = setup('counter4', { maxSamples: 4 })
    rec.sample()
    for (let i = 0; i < 9; i++) {
      sim.step()
      rec.sample()
    }
    expect(rec.trace.samples.map((s) => s.cycle)).toEqual([6, 7, 8, 9])
    expect([0, 1, 2, 3].map((i) => rec.snapshotAt!(i)!.cycle)).toEqual([6, 7, 8, 9])
    expect(rec.snapshotAt!(4)).toBeUndefined()
    rec.clear()
    expect(rec.snapshotAt!(0)).toBeUndefined()
  })

  it('works with a simulator without snapshot support (older mocks)', () => {
    const ex = example('counter4')
    const real = createSimulator(ex.fixture, 'counter4')
    const mock: Simulator = {
      top: real.top,
      ports: real.ports,
      get cycle() {
        return real.cycle
      },
      setInput: (n, v) => real.setInput(n, v),
      step: () => real.step(),
      reset: () => real.reset(),
      getWireValues: () => real.getWireValues(),
      getPortValues: () => real.getPortValues(),
      getOutputs: () => real.getOutputs(),
    }
    const rec = createTraceRecorder(mock, ex.fixture, 'counter4')
    rec.sample()
    expect(rec.snapshotAt!(0)).toBeUndefined()
    expect(rec.trace.samples).toHaveLength(1)
  })
})

describe('sample storage (append buffer, batched publication)', () => {
  it('evicts, truncates and restores with consistent indices across compactions', () => {
    const store = createSampleStore(3)
    const s = (cycle: number) => ({ cycle, values: [] })
    for (let c = 0; c < 10; c++) store.push(s(c), { cycle: c })
    expect(store.published().map((x) => x.cycle)).toEqual([7, 8, 9])
    expect([0, 1, 2].map((i) => store.snapshotAt(i)?.cycle)).toEqual([7, 8, 9])
    expect(store.snapshotAt(3)).toBeUndefined()
    store.truncate(0)
    store.push(s(20), { cycle: 20 })
    store.push(s(21), { cycle: 21 })
    store.push(s(22), { cycle: 22 })
    expect(store.published().map((x) => x.cycle)).toEqual([20, 21, 22])
    expect(store.snapshotAt(0)?.cycle).toBe(20)
    store.truncate(1.5) // non-integer: no-op
    expect(store.length).toBe(3)
  })

  it('publishes one array per change, not per read; old arrays never mutate', () => {
    const store = createSampleStore(5)
    store.push({ cycle: 0, values: [] }, undefined)
    const a = store.published()
    expect(store.published()).toBe(a)
    store.push({ cycle: 1, values: [] }, undefined)
    const b = store.published()
    expect(b).not.toBe(a)
    expect(a).toHaveLength(1)
    expect(b).toHaveLength(2)
  })

  it('100,000 samples with a 10,000 limit stay fast (no per-sample copy of the history)', () => {
    const { sim, rec } = setup('counter4', { maxSamples: 10_000 })
    const t0 = performance.now()
    for (let i = 0; i < 100_000; i++) {
      sim.step()
      rec.sample()
    }
    const ms = performance.now() - t0
    expect(rec.trace.samples).toHaveLength(10_000)
    expect(rec.trace.samples[9_999].cycle).toBe(100_000)
    expect(rec.snapshotAt!(0)!.cycle).toBe(90_001)
    expect(ms).toBeLessThan(5_000)
  })
})
