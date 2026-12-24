// Testbench run state: one run at a time, in time slices with progress, cancellable; the Gate and FPGA
// verdicts arrive separately (Timeline.onOutcome). Pure parts are in testbenchRun.ts.
import { useCallback, useMemo, useRef, useState, type RefObject } from 'react'
import type { Simulator, TbCheck, TbError, TestbenchResult, Trace } from '../../shared/types.ts'
import type { WaveMarker } from '../wave/index.ts'
import { hasTestbenchRunner, parseTestbench } from './engine.ts'
import {
  afterContinue,
  checkMarkers,
  checkSampleIndex,
  PROGRESS_MS,
  runOnTimeline,
  throttle,
  type TbRun,
} from './testbenchRun.ts'
import type { PerformResult, TbMismatch, TbProgress, Timeline } from './timeline.ts'
import { useLatest } from './useLatest.ts'

export interface TestbenchRunOptions {
  tlRef: RefObject<Timeline | null>
  refresh: () => void
  /** The testbench text (read when a run starts). */
  text: string
  /** The current design's simulator, for the parse errors shown while typing. */
  sim: Simulator | null
  /** The timeline's trace and the id of its sample 0 (useTimeline), to place the checks in it. */
  trace: Trace | null
  sampleBase: number
  /** First thing a run does (show the testbench tab). */
  onOpen: () => void
  /** Synthesize first when the design is out of date: true when it is current, else whether it worked. */
  prepare: () => true | Promise<boolean>
  /** The run is about to start on the current timeline (stop the clock, clear the travel note). */
  onStart: () => void
}

export interface TestbenchRunApi {
  run: TbRun | null
  running: boolean
  /** Progress of the run in progress. */
  progress: TbProgress | null
  /** Testbench line of the result the user clicked (highlighted in the testbench editor). */
  activeLine: number | null
  setActiveLine: (line: number | null) => void
  /** The gate result of the latest run. */
  result: TestbenchResult | null
  /** The run's errors, else (as you type) the parse errors. */
  errors: TbError[]
  checks: TbCheck[]
  /** First check where the gate and FPGA simulations disagree, and that check. */
  mismatch: TbMismatch | null
  mismatchCheck: TbCheck | undefined
  /** Waveform markers for the checks. */
  markers: WaveMarker[]
  /** Trace index of a check's moment, or null when it is gone (trace changed, or pushed out). */
  checkIndex: (c: TbCheck) => number | null
  /** Run the testbench (re-synthesizing first if the source was edited). Stable. */
  runTests: () => Promise<void>
  /** Stop the run; the results cover the checks so far. Stable. */
  cancel: () => void
  /** A new design's timeline: forget the old run, follow this one's late verdicts. */
  attach: (tl: Timeline) => void
  /** The user continued from the past on `tl`: the run is stale if its checks were dropped. */
  continued: (c: NonNullable<PerformResult['continuedFrom']>, tl: Timeline) => void
}

export function useTestbenchRun(opts: TestbenchRunOptions): TestbenchRunApi {
  const o = useLatest(opts)
  const [run, setRun] = useState<TbRun | null>(null)
  const [activeLine, setActiveLine] = useState<number | null>(null)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<TbProgress | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  /**
   * Runs in time slices (the page stays responsive) with progress; cancel stops it. A newer design
   * replacing the timeline meanwhile discards the results.
   */
  const runTests = useCallback(async () => {
    if (abortRef.current) return
    const abort = new AbortController()
    abortRef.current = abort
    const { text, onOpen, prepare } = o.current
    setRunning(true)
    onOpen()
    try {
      const ready = prepare()
      if (ready !== true && !(await ready)) return
      const tl = o.current.tlRef.current
      if (!tl || abort.signal.aborted) return
      o.current.onStart()
      setActiveLine(null)
      setProgress({ cycles: 0, totalCycles: 0, iceCycles: null })
      setRun(null)
      const outcome = await runOnTimeline(tl, text, {
        signal: abort.signal,
        onProgress: throttle(setProgress, PROGRESS_MS),
      })
      if (o.current.tlRef.current !== tl) return
      setRun({ outcome, stale: false })
      o.current.refresh()
    } finally {
      if (abortRef.current === abort) abortRef.current = null
      setRunning(false)
      setProgress(null)
    }
  }, [o])

  const cancel = useCallback(() => {
    abortRef.current?.abort()
    o.current.tlRef.current?.cancelRun()
  }, [o])

  const attach = useCallback((tl: Timeline) => {
    // The iCE40 result usually arrives after the gate result (placement, then a time-sliced replay).
    tl.onOutcome = (out) => setRun((r) => (r && r.outcome.id === out.id ? { ...r, outcome: out } : r))
    setRun(null)
    setActiveLine(null)
  }, [])

  const continued = useCallback(
    (c: NonNullable<PerformResult['continuedFrom']>, tl: Timeline) => setRun((r) => afterContinue(r, tl, c)),
    [],
  )

  const { text, sim, trace, sampleBase } = opts
  const liveErrors = useMemo<TbError[]>(() => {
    if (!hasTestbenchRunner || !sim) return []
    const p = parseTestbench(text, sim.ports)
    return p.ok ? [] : p.errors
  }, [text, sim])
  const result = run?.outcome.gate ?? null
  const errors = result && !result.ok ? result.errors : liveErrors
  const checks = useMemo(() => (result?.ok ? result.checks : []), [result])
  const mismatch = run?.outcome.mismatch ?? null
  const mismatchCheck = mismatch ? checks[mismatch.check] : undefined
  const markers = useMemo(
    () => checkMarkers(run, checks, sampleBase, trace),
    // `trace`: a new sample can push old ones out, which moves every index.
    [run, checks, sampleBase, trace],
  )
  const checkIndex = (c: TbCheck) => checkSampleIndex(c, run, sampleBase, trace)

  return {
    run,
    running,
    progress,
    activeLine,
    setActiveLine,
    result,
    errors,
    checks,
    mismatch,
    mismatchCheck,
    markers,
    checkIndex,
    runTests,
    cancel,
    attach,
    continued,
  }
}
