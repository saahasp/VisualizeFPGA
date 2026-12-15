import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import type { Logic, Trace } from '../../shared/types.ts'
import {
  bitPath,
  bitSegments,
  busSegments,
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
