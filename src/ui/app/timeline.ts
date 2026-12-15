// Phase 9: one place that drives both simulators (gate-level + iCE40) in lockstep, records the waveform,
// and implements time travel (view any sample, continue from it) and testbench runs. Pure (no React).
//
// The gate sim's TraceRecorder is the waveform. The iCE40 sim gets a shadow recorder with the same sample
// indices (its trace holds port values only), so restoring sample i restores both simulators.
// The iCE40 sim usually arrives later (place & route); until then every operation is queued and replayed.
import type {
  Logic,
  RunTestbenchFn,
  SimSnapshot,
  Simulator,
  TestbenchResult,
  Trace,
  TraceRecorder,
  TraceSample,
  TraceSignal,
} from '../../shared/types.ts'

/** Same limit for both recorders, so their sample indices stay aligned when old samples are dropped. */
export const MAX_SAMPLES = 10_000

/** Everything the user does to the simulators. */
export type Action = { t: 'set'; port: string; value: Logic[] } | { t: 'step' } | { t: 'reset' }

type Op = Action | { t: 'tb'; text: string; run: RunTestbenchFn } | { t: 'truncate'; index: number }

export function applyAction(sim: Simulator, a: Action) {
  if (a.t === 'set') sim.setInput(a.port, a.value)
  else if (a.t === 'step') sim.step()
  else sim.reset()
}

/**
 * Recorder for the iCE40 sim aligned with the gate trace: same signal list, port signals hold the iCE40
 * sim's port values, internal signals are x (placed nets have other ids). Keeps one snapshot per sample.
 */
export function createShadowRecorder(
  sim: Simulator,
  signals: readonly TraceSignal[],
  maxSamples = MAX_SAMPLES,
): TraceRecorder {
  const sigs = [...signals]
  let samples: TraceSample[] = []
  let snaps: (SimSnapshot | undefined)[] = []
  let trace: Trace = { signals: sigs, samples }
  return {
    get trace() {
      return trace
    },
    sample() {
      const ports = sim.getPortValues()
      const values = sigs.map((s) => ports[s.name] ?? Array<Logic>(s.width).fill('x'))
      samples = [...samples, { cycle: sim.cycle, values }]
      snaps.push(sim.snapshot?.())
      if (samples.length > maxSamples) {
        samples = samples.slice(samples.length - maxSamples)
        snaps.splice(0, snaps.length - maxSamples)
      }
      trace = { signals: sigs, samples }
    },
    clear() {
      samples = []
      snaps = []
      trace = { signals: sigs, samples }
    },
    snapshotAt: (i) => (Number.isInteger(i) && i >= 0 ? snaps[i] : undefined),
    truncate(i) {
      const n = Math.max(0, Math.min(samples.length, i + 1))
      samples = samples.slice(0, n)
      snaps.length = n
      trace = { signals: sigs, samples }
    },
    toVcd: () => '',
  }
}

export interface PerformResult {
  /** Set when the action was applied while viewing the past: the sample it continued from. */
  continuedFrom?: { sample: number; cycle: number; dropped: number }
}

export class Timeline {
  readonly sim: Simulator
  readonly rec: TraceRecorder | null
  private iceSim: Simulator | null = null
  private iceRec: TraceRecorder | null = null
  /** Operations since creation, replayed on the iCE40 sim when it arrives (null once it has). */
  private ops: Op[] | null = []
  /** Sample being viewed (time travel), or null = live (the latest sample). */
  private viewIndex: number | null = null

  constructor(sim: Simulator, rec: TraceRecorder | null) {
    this.sim = sim
    this.rec = rec
    rec?.sample()
  }

  get ice(): Simulator | null {
    return this.iceSim
  }
  get trace(): Trace | null {
    return this.rec?.trace ?? null
  }
  get length(): number {
    return this.rec?.trace.samples.length ?? 0
  }
  /** Sample index being viewed, or null when live. */
  get viewing(): number | null {
    return this.viewIndex
  }
  /** Whether the simulators can rewind (the engine implements snapshot/restore). */
  get canTravel(): boolean {
    return !!this.rec?.snapshotAt && !!this.sim.restore && !!this.rec.truncate
  }

  /** The iCE40 simulator arrived: replay everything so far (it starts in the same power-up state). */
  attachIce(ice: Simulator) {
    const signals = this.rec?.trace.signals ?? []
    this.iceSim = ice
    this.iceRec = createShadowRecorder(ice, signals)
    this.iceRec.sample()
    for (const op of this.ops ?? []) this.applyIce(op)
    this.ops = null
    if (this.viewIndex !== null) this.restoreIce(this.viewIndex)
  }

  private applyIce(op: Op) {
    const ice = this.iceSim!
    const rec = this.iceRec!
    if (op.t === 'tb') runOn(op.text, ice, rec, op.run)
    else if (op.t === 'truncate') {
      rec.truncate?.(op.index)
      const s = rec.snapshotAt?.(op.index)
      if (s) ice.restore?.(s)
    } else {
      applyAction(ice, op)
      rec.sample()
    }
  }

  private toIce(op: Op) {
    if (this.iceSim) this.applyIce(op)
    else this.ops?.push(op)
  }

  private restoreIce(i: number) {
    const s = this.iceRec?.snapshotAt?.(i)
    if (s) this.iceSim?.restore?.(s)
  }

  /**
   * Show sample `i`: both simulators return to that moment. `i` at (or past) the latest sample = live.
   * Returns false when time travel isn't possible.
   */
  view(i: number): boolean {
    const n = this.length
    if (!this.canTravel || n === 0) return false
    const idx = Math.max(0, Math.min(n - 1, Math.round(i)))
    const s = this.rec!.snapshotAt!(idx)
    if (!s) return false
    this.sim.restore!(s)
    this.restoreIce(idx)
    this.viewIndex = idx >= n - 1 ? null : idx
    return true
  }

  /** Back to the latest sample. */
  live() {
    if (this.viewIndex !== null) this.view(this.length - 1)
    this.viewIndex = null
  }

  /** Apply an action to both simulators and record a sample. While viewing the past, continue from there. */
  perform(a: Action): PerformResult {
    const out: PerformResult = {}
    if (this.viewIndex !== null && this.rec?.truncate) {
      const i = this.viewIndex
      const dropped = this.length - 1 - i
      out.continuedFrom = { sample: i, cycle: this.rec.trace.samples[i]?.cycle ?? this.sim.cycle, dropped }
      this.rec.truncate(i)
      this.toIce({ t: 'truncate', index: i })
    }
    this.viewIndex = null
    applyAction(this.sim, a)
    this.rec?.sample()
    this.toIce(a)
    return out
  }

  /** Run a testbench: it replaces the trace; afterwards both simulators are in the final state (live). */
  runTestbench(text: string, run: RunTestbenchFn): TestbenchResult {
    this.live()
    const before = this.rec?.trace
    const rec = this.rec ?? createShadowRecorder(this.sim, [])
    const r = run(text, this.sim, rec)
    // Nothing ran (parse errors): leave the iCE40 sim alone too.
    if (this.rec && this.rec.trace === before) return r
    if (this.iceSim) runOn(text, this.iceSim, this.iceRec!, run)
    else this.ops = [{ t: 'tb', text, run }]
    return r
  }
}

function runOn(text: string, sim: Simulator, rec: TraceRecorder, run: RunTestbenchFn) {
  try {
    run(text, sim, rec)
  } catch (e) {
    console.error('Testbench on the iCE40 simulator failed', e)
  }
}
