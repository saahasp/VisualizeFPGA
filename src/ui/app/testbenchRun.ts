// Testbench run state without React: running a testbench on the timeline (with throttled progress and a
// crash turned into a result), where its checks sit in the trace, and when they stop pointing anywhere.
// useTestbenchRun.ts holds the state.
import type { TbCheck, TestbenchResult, Trace } from '../../shared/types.ts'
import type { StartTestbenchFn } from '../../shared/types.ts'
import { startTestbench } from './engine.ts'
import { describeCheck } from './testbench.ts'
import type { PerformResult, TbOutcome, TbProgress, Timeline } from './timeline.ts'
import type { WaveMarker } from '../wave/index.ts'
import { errorMessage } from './designFlow.ts'

/**
 * Latest testbench run: gate and iCE40 results (src/ui/app/timeline.ts). `stale`: the trace no longer
 * holds its samples (changed afterwards).
 */
export interface TbRun {
  outcome: TbOutcome
  stale: boolean
}

/** "12,345 / 100,001 cycles" for the run in progress (plus the iCE40 replay when it lags behind). */
export function tbProgressText(p: TbProgress | null): string {
  if (!p || !p.totalCycles) return 'running…'
  const n = (x: number) => x.toLocaleString('en-US')
  const ice = p.iceCycles !== null && p.iceCycles < p.cycles ? ` (FPGA ${n(p.iceCycles)})` : ''
  return `${n(p.cycles)} / ${n(p.totalCycles)} cycles${ice}`
}

/** Trace index of a check's moment, or null when it is gone (trace changed, or pushed out of the history). */
export function checkSampleIndex(
  c: TbCheck,
  run: TbRun | null,
  base: number,
  trace: Trace | null,
): number | null {
  if (!run || run.stale || !trace) return null
  const i = c.sample + run.outcome.base - base
  return i >= 0 && i < trace.samples.length ? i : null
}

/** Waveform markers for the run's checks (none for a stale run or for samples pushed out of the history). */
export function checkMarkers(
  run: TbRun | null,
  checks: readonly TbCheck[],
  base: number,
  trace: Trace | null,
): WaveMarker[] {
  if (!run || run.stale) return []
  return checks.flatMap((c, i) => {
    const sample = checkSampleIndex(c, run, base, trace)
    if (sample === null) return []
    return [
      {
        id: i,
        sample,
        pass: c.pass,
        label: `${c.pass ? '✓' : '✗'} line ${c.line}: ${c.message ? `${c.message} — ` : ''}${describeCheck(c)}`,
      },
    ]
  })
}

/**
 * The run after the user continued from the past (`continuedFrom`): stale when any of its checks was in the
 * dropped samples. Returns `run` itself when nothing changed.
 */
export function afterContinue(
  run: TbRun | null,
  tl: Pick<Timeline, 'rawIndex'>,
  c: NonNullable<PerformResult['continuedFrom']>,
): TbRun | null {
  return run &&
    !run.stale &&
    run.outcome.gate.ok &&
    run.outcome.gate.checks.some((k) => tl.rawIndex(k.sample, run.outcome) > c.sample)
    ? { ...run, stale: true }
    : run
}

/** `fn`, called at most once per `ms` (the rest are dropped). Re-rendering the app is the costly part. */
export function throttle<T>(fn: (x: T) => void, ms: number, now = () => performance.now()): (x: T) => void {
  let shown = 0
  return (x) => {
    const t = now()
    if (t - shown < ms) return
    shown = t
    fn(x)
  }
}

/** Progress updates per second at most ~8. */
export const PROGRESS_MS = 120

/**
 * Run `text` on the timeline in time slices. A crash becomes a failed gate result (outcome id -1). The
 * returned outcome is the timeline's latest copy when it is still this run (the iCE40 verdict may have
 * arrived meanwhile).
 */
export async function runOnTimeline(
  tl: Timeline,
  text: string,
  opts: { signal: AbortSignal; onProgress: (p: TbProgress) => void },
  start: StartTestbenchFn = startTestbench,
): Promise<TbOutcome> {
  let outcome: TbOutcome
  try {
    outcome = await tl.runTestbenchAsync(text, start, opts)
  } catch (e) {
    const gate: TestbenchResult = {
      ok: false,
      errors: [{ line: 1, message: `Testbench crashed: ${errorMessage(e)}` }],
    }
    outcome = { id: -1, gate, ice: { state: 'skipped' }, base: 0 }
  }
  return tl.outcome?.id === outcome.id ? tl.outcome : outcome
}
