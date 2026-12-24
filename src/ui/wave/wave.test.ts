import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import type { Logic, Trace } from '../../shared/types.ts'
import { isStepSample } from '../../shared/types.ts'
import {
  bitPath,
  bitSegments,
  busSegments,
  clockEdges,
  formatValue,
  rulerTicks,
  sampleAt,
  stateNamesFor,
} from './geometry.ts'

const trace: Trace = {
  signals: [
    { name: 'clk', width: 1, kind: 'input', bits: [2] },
    { name: 'count', width: 4, kind: 'output', bits: [3, 4, 5, 6] },
    { name: 'state', width: 2, kind: 'internal', bits: [7, 8] },
  ],
  samples: (
    [
      [0, [0, 0, 0, 0], [0, 0]],
      [0, [0, 0, 0, 0], [0, 0]],
      [1, [1, 0, 0, 0], [1, 0]],
      [1, [0, 1, 0, 1], [1, 0]],
      ['x', ['x', 0, 0, 0], [0, 1]],
    ] as [Logic, Logic[], Logic[]][]
  ).map(([c, n, s], i) => ({ cycle: i < 2 ? 0 : i - 1, values: [[c], n, s] })),
}

describe('waveform geometry', () => {
  it('merges equal 1-bit samples into segments', () => {
    expect(bitSegments(trace, 0, 0, 5, 10)).toEqual([
      { x0: 0, x1: 20, v: 0 },
      { x0: 20, x1: 40, v: 1 },
      { x0: 40, x1: 50, v: 'x' },
    ])
    expect(bitSegments(trace, 0, 1, 3, 10)).toEqual([
      { x0: 10, x1: 20, v: 0 },
      { x0: 20, x1: 30, v: 1 },
    ])
  })

  it('draws a square wave and leaves x out', () => {
    const d = bitPath(bitSegments(trace, 0, 0, 5, 10), 0, 20)
    expect(d).toBe('M0,17L20,17L20,17L20,3L40,3')
  })

  it('splits buses at value changes with hex / decimal labels', () => {
    expect(busSegments(trace, 1, 0, 5, 10, 'hex').map((s) => [s.x0, s.x1, s.text, s.unknown])).toEqual([
      [0, 20, '0', false],
      [20, 30, '1', false],
      [30, 40, 'A', false],
      [40, 50, 'x', true],
    ])
    expect(busSegments(trace, 1, 0, 5, 10, 'dec')[2].text).toBe('10')
    expect(formatValue([0, 1, 0, 1], 'bin')).toBe('1010')
  })

  it('labels state signals with FSM state names', () => {
    const fsms = EXAMPLES.find((e) => e.name === 'gcd')!.analysis.fsms
    const names = stateNamesFor(trace.signals[2], fsms)
    expect(names?.get('01')).toBe('CALC')
    expect(stateNamesFor(trace.signals[1], fsms)).toBeNull()
    expect(busSegments(trace, 2, 0, 5, 10, 'hex', names).map((s) => s.text)).toEqual(['IDLE', 'CALC', 'DONE'])
  })

  it('puts ruler ticks at cycle boundaries and maps x to samples', () => {
    const ticks = rulerTicks(trace, 0, 5, 50)
    expect(ticks.filter((t) => t.major).map((t) => t.label)).toEqual(['0', '1', '2', '3'])
    expect(sampleAt(55, 10, 5)).toBe(4)
    expect(sampleAt(-3, 10, 5)).toBe(0)
    expect(sampleAt(25, 10, 5)).toBe(2)
  })
})

describe('waveform geometry: synthetic clock edges (finding 3)', () => {
  // Like the engine recorder's output for a design with a posedge register qp and a negedge register qn:
  // samples = power-up, Step, input change (en), Step. clk is sampled low after every Step.
  const mixed: Trace = {
    signals: [
      { name: 'clk', width: 1, kind: 'input', bits: [2], clock: 'both' },
      { name: 'en', width: 1, kind: 'input', bits: [3] },
      { name: 'qp', width: 1, kind: 'output', bits: [5] },
      { name: 'qn', width: 1, kind: 'output', bits: [6], stepPhase: 'fall' },
      { name: 'cnt', width: 2, kind: 'output', bits: [7, 8], stepPhase: 'fall' },
    ],
    samples: [
      { cycle: 0, values: [[0], [0], [0], [0], [0, 0]] },
      { cycle: 1, values: [[0], [0], [1], [1], [1, 0]] },
      { cycle: 1, values: [[0], [1], [1], [1], [1, 0]] },
      { cycle: 2, values: [[0], [1], [0], [0], [0, 1]] },
    ],
  }
  const segs = (si: number, first = 0, last = 4) =>
    bitSegments(mixed, si, first, last, 10).map((s) => [s.x0, s.x1, s.v])

  it('pulses the clock within each Step sample only', () => {
    expect(isStepSample(mixed.samples, 0)).toBe(false)
    expect([1, 2, 3].map((i) => isStepSample(mixed.samples, i))).toEqual([true, false, true])
    expect(segs(0)).toEqual([
      [0, 10, 0],
      [10, 15, 1],
      [15, 30, 0],
      [30, 35, 1],
      [35, 40, 0],
    ])
  })

  it('posedge registers change at the rise, negedge registers at the fall', () => {
    expect(segs(2)).toEqual([
      [0, 10, 0],
      [10, 30, 1],
      [30, 40, 0],
    ])
    expect(segs(3)).toEqual([
      [0, 15, 0],
      [15, 35, 1],
      [35, 40, 0],
    ])
    expect(segs(1)).toEqual([
      [0, 20, 0],
      [20, 40, 1],
    ]) // input changes start at the column
    expect(busSegments(mixed, 4, 0, 4, 10, 'hex').map((s) => [s.x0, s.x1, s.text])).toEqual([
      [0, 15, '0'],
      [15, 35, '1'],
      [35, 40, '2'],
    ])
    // A window starting mid-trace starts at its first column.
    expect(segs(3, 3)).toEqual([[30, 40, 0]])
  })

  it('marks the active clock edges', () => {
    const clk = bitSegments(mixed, 0, 0, 4, 10)
    const edges = (c: Trace['signals'][number]['clock']) =>
      clockEdges(clk, c).map((e) => [e.x, e.rise, e.active])
    expect(edges('posedge')).toEqual([
      [10, true, true],
      [15, false, false],
      [30, true, true],
      [35, false, false],
    ])
    expect(edges('negedge').map((e) => e[2])).toEqual([false, true, false, true])
    expect(edges('both').every((e) => e[2])).toBe(true)
    expect(edges('unknown').some((e) => e[2])).toBe(false) // generic pulse, no arrow
  })

  it('a clock already high before Step only falls', () => {
    const t: Trace = {
      signals: [{ name: 'clk', width: 1, kind: 'input', bits: [2], clock: 'posedge' }],
      samples: [
        { cycle: 0, values: [[1]] },
        { cycle: 1, values: [[0]] },
      ],
    }
    const s = bitSegments(t, 0, 0, 2, 10)
    expect(s.map((x) => [x.x0, x.x1, x.v])).toEqual([
      [0, 15, 1],
      [15, 20, 0],
    ])
    expect(clockEdges(s, 'posedge')).toEqual([{ x: 15, rise: false, active: false }])
  })

  it('signals without clock metadata (older traces) keep one value per column', () => {
    expect(bitSegments(trace, 0, 0, 5, 10)[1]).toEqual({ x0: 20, x1: 40, v: 1 })
  })
})
