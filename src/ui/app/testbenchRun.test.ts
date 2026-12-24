import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import type { TbCheck } from '../../shared/types.ts'
import { createIce40Simulator, createSimulator, createTraceRecorder } from './engine.ts'
import {
  afterContinue,
  checkMarkers,
  checkSampleIndex,
  runOnTimeline,
  tbProgressText,
  throttle,
  type TbRun,
} from './testbenchRun.ts'
import { MAX_SAMPLES, Timeline, type TbProgress } from './timeline.ts'

const counter = EXAMPLES.find((e) => e.name === 'counter4')!

function make() {
  const sim = createSimulator(counter.fixture, counter.name)
  const rec = createTraceRecorder(sim, counter.fixture, counter.name, { maxSamples: MAX_SAMPLES })
  const tl = new Timeline(sim, rec)
  tl.attachIce(createIce40Simulator(counter.placed))
  return tl
}

const run = async (tl: Timeline, text = counter.testbench) => {
  const progress: TbProgress[] = []
  const outcome = await runOnTimeline(tl, text, {
    signal: new AbortController().signal,
    onProgress: (p) => progress.push(p),
  })
  return { outcome, progress }
}

describe('runOnTimeline', () => {
  it('runs the example testbench on both simulators', async () => {
    const tl = make()
    const { outcome, progress } = await run(tl)
    expect(outcome.gate.ok && outcome.gate.failed).toBe(0)
    expect(outcome.ice.state).toBe('done')
    expect(outcome.mismatch).toBeNull()
    expect(outcome).toBe(tl.outcome)
    expect(progress.length).toBeGreaterThan(0)
  })

  it('a crashing runner becomes a failed gate result', async () => {
    const tl = make()
    const outcome = await runOnTimeline(
      tl,
      'reset',
      { signal: new AbortController().signal, onProgress: () => {} },
      () => {
        throw new Error('kaboom')
      },
    )
    expect(outcome).toEqual({
      id: -1,
      gate: { ok: false, errors: [{ line: 1, message: 'Testbench crashed: kaboom' }] },
      ice: { state: 'skipped' },
      base: 0,
    })
  })

  it('an aborted run covers the checks so far', async () => {
    const tl = make()
    const abort = new AbortController()
    abort.abort()
    const outcome = await runOnTimeline(tl, counter.testbench, { signal: abort.signal, onProgress: () => {} })
    expect(outcome.cancelled).toBeDefined()
  })
})

describe('checks in the trace', () => {
  it('markers and sample indexes follow the trace; a stale run has none', async () => {
    const tl = make()
    const { outcome } = await run(tl)
    if (!outcome.gate.ok) throw new Error('expected a passing run')
    const checks = outcome.gate.checks
    const r: TbRun = { outcome, stale: false }
    const markers = checkMarkers(r, checks, tl.firstSampleId, tl.trace)
    expect(markers).toHaveLength(checks.length)
    expect(markers[0].label).toMatch(/^✓ line \d+: /)
    for (const [i, c] of checks.entries())
      expect(checkSampleIndex(c, r, tl.firstSampleId, tl.trace)).toBe(markers[i].sample)
    expect(checkMarkers({ ...r, stale: true }, checks, tl.firstSampleId, tl.trace)).toEqual([])
    expect(checkSampleIndex(checks[0], null, 0, tl.trace)).toBeNull()
    const gone: TbCheck = { ...checks[0], sample: 1e9 }
    expect(checkSampleIndex(gone, r, tl.firstSampleId, tl.trace)).toBeNull()
  })

  it('continuing from the past makes the run stale only when its checks were dropped', async () => {
    const tl = make()
    const { outcome } = await run(tl)
    const r: TbRun = { outcome, stale: false }
    // Continuing from the last sample drops nothing the run checked.
    const last = tl.trace!.samples.length - 1
    expect(afterContinue(r, tl, { sample: last, cycle: 0, dropped: 0 })).toBe(r)
    tl.view(0)
    const { continuedFrom } = tl.perform({ t: 'step' })
    expect(continuedFrom).toBeDefined()
    expect(afterContinue(r, tl, continuedFrom!)).toEqual({ ...r, stale: true })
    expect(afterContinue(null, tl, continuedFrom!)).toBeNull()
  })
})

describe('progress', () => {
  it('formats cycles, with the FPGA replay only when it lags', () => {
    expect(tbProgressText(null)).toBe('running…')
    expect(tbProgressText({ cycles: 0, totalCycles: 0, iceCycles: null })).toBe('running…')
    expect(tbProgressText({ cycles: 12345, totalCycles: 100001, iceCycles: null })).toBe(
      '12,345 / 100,001 cycles',
    )
    expect(tbProgressText({ cycles: 20, totalCycles: 40, iceCycles: 5 })).toBe('20 / 40 cycles (FPGA 5)')
    expect(tbProgressText({ cycles: 20, totalCycles: 40, iceCycles: 20 })).toBe('20 / 40 cycles')
  })

  it('throttle drops calls closer than the interval', () => {
    let t = 1000
    const seen: number[] = []
    const f = throttle(
      (x: number) => seen.push(x),
      120,
      () => t,
    )
    f(1)
    t += 50
    f(2)
    t += 100
    f(3)
    expect(seen).toEqual([1, 3])
  })
})
