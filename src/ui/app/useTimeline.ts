// The simulators' timeline in React state: the current Timeline (src/ui/app/timeline.ts, both simulators,
// the waveform recorder and time travel), what the views show of it, and the free-running clock.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { Trace } from '../../shared/types.ts'
import { continuedNote, EMPTY_SNAPSHOT, takeSnapshot, type Snapshot } from './snapshot.ts'
import type { Action, PerformResult, Timeline } from './timeline.ts'
import { useLatest } from './useLatest.ts'

export interface TimelineHandlers {
  /** An action threw (the message goes to the error panel). */
  onError: (message: string) => void
  /** An action continued from the past: the samples after `c.sample` were dropped. */
  onContinued: (c: NonNullable<PerformResult['continuedFrom']>, tl: Timeline) => void
}

export interface TimelineApi {
  tlRef: RefObject<Timeline | null>
  snap: Snapshot
  trace: Trace | null
  /** Id of trace sample 0 (Timeline.firstSampleId), to place a run's checks after old samples dropped out. */
  sampleBase: number
  /** Time travel: the sample being viewed; null = live (follow the latest sample). */
  viewing: number | null
  /** "Continued from cycle N…" after acting while viewing the past. */
  travelNote: string | null
  setTravelNote: (note: string | null) => void
  /** The clock runs by itself at `hz`. */
  running: boolean
  setRunning: (running: boolean) => void
  hz: number
  setHz: (hz: number) => void
  /** Re-read both simulators and the trace. `stepped` keeps the old values (FSM-D transition animation). */
  refresh: (opts?: { stepped?: boolean }) => void
  /** Make `tl` the current timeline (stops the old one's testbench run). */
  replace: (tl: Timeline) => void
  perform: (a: Action) => void
  viewSample: (i: number) => void
  backToLive: () => void
}

export function useTimeline(handlers: TimelineHandlers): TimelineApi {
  const tlRef = useRef<Timeline | null>(null)
  const h = useLatest(handlers)
  const [snap, setSnap] = useState<Snapshot>(EMPTY_SNAPSHOT)
  const [trace, setTrace] = useState<Trace | null>(null)
  const [sampleBase, setSampleBase] = useState(0)
  const [viewing, setViewing] = useState<number | null>(null)
  const [travelNote, setTravelNote] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const [hz, setHz] = useState(4)

  const refresh = useCallback((opts: { stepped?: boolean } = {}) => {
    const tl = tlRef.current
    if (!tl) return setSnap(EMPTY_SNAPSHOT)
    setTrace(tl.trace)
    setSampleBase(tl.firstSampleId)
    setViewing(tl.viewing)
    setSnap((s) => takeSnapshot(tl, s, opts.stepped))
  }, [])

  const replace = useCallback((tl: Timeline) => {
    tlRef.current?.cancelRun()
    tlRef.current = tl
    setTravelNote(null)
  }, [])

  /**
   * Apply one action to both simulators (lockstep), then refresh the views. While viewing the past this
   * continues from there: the later samples are dropped, and the UI says so.
   */
  const perform = useCallback(
    (a: Action) => {
      const tl = tlRef.current
      if (!tl) return
      try {
        const { continuedFrom: c } = tl.perform(a)
        if (c) {
          setTravelNote(continuedNote(c))
          h.current.onContinued(c, tl)
        }
      } catch (e) {
        h.current.onError(e instanceof Error ? e.message : String(e))
      }
      refresh({ stepped: a.t === 'step' })
    },
    [refresh, h],
  )

  /** Time travel: show sample `i` everywhere (gates, FPGA, FSM-D, inputs/outputs). At the end = live. */
  const viewSample = useCallback(
    (i: number) => {
      const tl = tlRef.current
      if (!tl) return
      setRunning(false)
      setTravelNote(null)
      tl.view(i)
      refresh()
    },
    [refresh],
  )

  const backToLive = useCallback(() => {
    tlRef.current?.live()
    setTravelNote(null)
    refresh()
  }, [refresh])

  // Auto-run the clock.
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => perform({ t: 'step' }), 1000 / hz)
    return () => clearInterval(t)
  }, [running, hz, perform])

  return {
    tlRef,
    snap,
    trace,
    sampleBase,
    viewing,
    travelNote,
    setTravelNote,
    running,
    setRunning,
    hz,
    setHz,
    refresh,
    replace,
    perform,
    viewSample,
    backToLive,
  }
}
