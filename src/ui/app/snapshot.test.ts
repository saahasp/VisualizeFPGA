import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import { createIce40Simulator, createSimulator } from './engine.ts'
import { continuedNote, EMPTY_SNAPSHOT, takeSnapshot } from './snapshot.ts'
import { applyAction } from './timeline.ts'

const counter = EXAMPLES.find((e) => e.name === 'counter4')!

describe('takeSnapshot', () => {
  it('reads both simulators; keeps the old values only after a step', () => {
    const sim = createSimulator(counter.fixture, counter.name)
    const ice = createIce40Simulator(counter.placed)
    const s0 = takeSnapshot({ sim, ice: null }, EMPTY_SNAPSHOT)
    expect(s0.iceValues.size).toBe(0)
    expect(s0.mismatch).toEqual([])
    expect(s0.previousValues).toBeUndefined()
    for (const s of [sim, ice]) applyAction(s, { t: 'reset' })
    const s1 = takeSnapshot({ sim, ice }, s0, true)
    expect(s1.previousValues).toBe(s0.values)
    expect(s1.cycle).toBe(sim.cycle)
    expect(s1.ports.count).toEqual(sim.getPortValues().count)
    expect(s1.mismatch).toEqual([])
    expect(s1.iceValues.size).toBeGreaterThan(0)
    // Only the gate sim steps: the outputs now differ.
    applyAction(sim, { t: 'step' })
    expect(takeSnapshot({ sim, ice }, s1).mismatch).toEqual(['count'])
  })

  it('describes continuing from the past', () => {
    expect(continuedNote({ sample: 3, cycle: 2, dropped: 1 })).toBe(
      'Continued from cycle 2 (sample #3); 1 later sample was dropped.',
    )
    expect(continuedNote({ sample: 3, cycle: 2, dropped: 4 })).toBe(
      'Continued from cycle 2 (sample #3); 4 later samples were dropped.',
    )
  })
})
