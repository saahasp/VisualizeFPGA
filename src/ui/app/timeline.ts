// Phase 9: one place that drives both simulators (gate-level + iCE40) in lockstep, records the waveform,
// and implements time travel (view any sample, continue from it) and testbench runs. No React.
//
// The gate sim's TraceRecorder is the waveform. The iCE40 sim gets a shadow recorder with the same sample
// indices (its trace holds port values only), so restoring sample i restores both simulators. Both drop
// old samples at the same limit, so indices stay aligned after eviction too.
// The iCE40 sim usually arrives later (place & route); until then every operation is queued, and replayed
// (in time slices, see attachIce) when it arrives.
//
// Testbench runs: runTestbenchAsync runs in time slices that yield to the event loop (progress, cancel).
// Both simulators run the script; the outcome keeps the gate result, the iCE40 ("FPGA") result, and the
// first check where they disagree.
import { createSampleStore } from '../../engine/trace/index.ts'
import type {
  Logic,
  RunTestbenchFn,
  Simulator,
  StartTestbenchFn,
  TbRunner,
  TestbenchResult,
  Trace,
  TraceRecorder,
  TraceSignal,
} from '../../shared/types.ts'

/** Same limit for both recorders, so their sample indices stay aligned when old samples are dropped. */
export const MAX_SAMPLES = 10_000

/** Everything the user does to the simulators. */
export type Action = { t: 'set'; port: string; value: Logic[] } | { t: 'step' } | { t: 'reset' }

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
  const store = createSampleStore(maxSamples)
  let trace: Trace = { signals: sigs, samples: store.published() }
  return {
    get trace() {
      const s = store.published()
      if (s !== trace.samples) trace = { signals: sigs, samples: s }
      return trace
    },
    sample() {
      const ports = sim.getPortValues()
      const values = sigs.map((s) => ports[s.name] ?? Array<Logic>(s.width).fill('x'))
      store.push({ cycle: sim.cycle, values }, sim.snapshot?.())
    },
    clear: () => store.clear(),
    snapshotAt: (i) => store.snapshotAt(i),
    truncate: (i) => store.truncate(Math.max(-1, Math.round(i))),
    toVcd: () => '',
  }
}

/** A synchronous runner as a (one-piece) resumable one. */
export function fromRun(run: RunTestbenchFn): StartTestbenchFn {
  return (text, sim, recorder) => {
    let result: TestbenchResult | null = null
    let taken = 0
    return {
      get done() {
        return result !== null
      },
      get taken() {
        return taken
      },
      get cycles() {
        return result?.ok ? result.cycles : 0
      },
      totalCycles: 0,
      line: 0,
      advance() {
        if (!result) {
          const before = recorder.trace
          result = run(text, sim, recorder)
          // Nothing ran (parse errors) when the trace object is unchanged.
          if (recorder.trace !== before) taken = Math.max(1, recorder.trace.samples.length)
        }
        return true
      },
      result: () => result ?? { ok: false, errors: [{ line: 1, message: 'Testbench did not run' }] },
    }
  }
}

export interface PerformResult {
  /** Set when the action was applied while viewing the past: the sample it continued from. */
  continuedFrom?: { sample: number; cycle: number; dropped: number }
}

/** The iCE40 ("FPGA") side of a testbench run. */
export type IceVerdict =
  /** The iCE40 simulator is not here yet (placing; the UI knows whether placement failed). */
  | { state: 'pending' }
  /** Replaying the script on it. */
  | { state: 'running'; cycles: number; totalCycles: number }
  | { state: 'done'; result: TestbenchResult }
  /** Nothing to compare (the gate run did not start: parse or limit errors). */
  | { state: 'skipped' }

/** First check where the two simulators disagree. */
export interface TbMismatch {
  /** Index into both results' `checks`. */
  check: number
  line: number
  cycle: number
  /** The checked port, and every output port whose value differs at that moment. */
  port: string
  ports: string[]
  gate: Logic[]
  ice: Logic[]
}

export interface TbOutcome {
  /** Run number (each run gets a new one). */
  id: number
  gate: TestbenchResult
  ice: IceVerdict
  /** The run was stopped (Cancel, or the user acted) before the end: results cover the checks so far. */
  cancelled?: { line: number; cycle: number }
  /** First disagreement once both results are in; null = they agree at every check. */
  mismatch?: TbMismatch | null
  /** Id of trace sample 0 when the run ended (see Timeline.sampleIndex). */
  base: number
}

export interface TbProgress {
  cycles: number
  totalCycles: number
  /** Cycles the iCE40 sim has replayed (null when it is not attached). */
  iceCycles: number | null
}

export interface TimelineOptions {
  /** Must equal the gate recorder's maxSamples (default MAX_SAMPLES). */
  maxSamples?: number
  /** Work per time slice before yielding to the event loop (ms). */
  sliceMs?: number
  /** How to yield (default: a MessageChannel message, else setTimeout 0). */
  yieldFn?: () => Promise<void>
  now?: () => number
}

/** Yield to the event loop: the browser can paint and handle input before the next slice. */
export function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof MessageChannel === 'undefined') return void setTimeout(resolve, 0)
    const ch = new MessageChannel()
    ch.port1.onmessage = () => {
      ch.port1.close()
      resolve()
    }
    ch.port2.postMessage(null)
  })
}

/** Samples per advance() call between clock reads. */
const CHUNK = 128

type Outs = Record<string, Logic[]>

/** One testbench run (both simulators). */
interface Run {
  outcome: TbOutcome
  text: string
  start: StartTestbenchFn
  gate: TbRunner
  /** Outputs at each check, per simulator (for the comparison). */
  gateOuts: Outs[]
  iceOuts: Outs[]
  /** Samples the iCE40 replay may take: the gate's progress while it runs, then final. */
  limit: number
  final: boolean
  iceDone: boolean
}

type IceOp = Action | { t: 'truncate'; index: number } | { t: 'tb'; run: Run; runner?: TbRunner }

export class Timeline {
  readonly sim: Simulator
  readonly rec: TraceRecorder | null
  private iceSim: Simulator | null = null
  private iceRec: TraceRecorder | null = null
  /** Operations the iCE40 sim has not applied yet (all of them until it arrives). */
  private iceQueue: IceOp[] = []
  private pumping = false
  /** Sample being viewed (time travel), or null = live (the latest sample). */
  private viewIndex: number | null = null
  /** Id of trace sample 0: counts samples dropped from the front since the last testbench run. */
  private firstId = 0
  private run: Run | null = null
  private runSeq = 0
  /** The testbench run in progress (runTestbenchAsync), if any. */
  private active: Run | null = null
  private readonly maxSamples: number
  private readonly sliceMs: number
  private readonly yieldFn: () => Promise<void>
  private readonly now: () => number
  /** Called whenever the latest run's outcome changes (e.g. the iCE40 result arrives later). */
  onOutcome: ((o: TbOutcome) => void) | null = null

  constructor(sim: Simulator, rec: TraceRecorder | null, opts: TimelineOptions = {}) {
    this.sim = sim
    this.rec = rec
    this.maxSamples = opts.maxSamples ?? MAX_SAMPLES
    this.sliceMs = opts.sliceMs ?? 12
    this.yieldFn = opts.yieldFn ?? yieldToEventLoop
    this.now = opts.now ?? (() => performance.now())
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
  /** A testbench run is in progress. */
  get running(): boolean {
    return this.active !== null
  }
  /** The iCE40 sim is attached and has applied everything (it shows the same moment as the gate sim). */
  get iceReady(): boolean {
    return !!this.iceSim && this.iceQueue.length === 0
  }
  /** Outcome of the latest testbench run. */
  get outcome(): TbOutcome | null {
    return this.run?.outcome ?? null
  }

  /**
   * Trace index of a sample of `outcome`'s run (e.g. TbCheck.sample), after later samples pushed old ones
   * out; null when it is no longer in the trace.
   */
  sampleIndex(sample: number, outcome: TbOutcome | null = this.outcome): number | null {
    const i = this.rawIndex(sample, outcome)
    return i >= 0 && i < this.length ? i : null
  }
  /** Id of trace sample 0 (ids = TbCheck.sample + TbOutcome.base); grows as old samples are pushed out. */
  get firstSampleId(): number {
    return this.firstId
  }
  /** Like sampleIndex, without the range check (negative = pushed out of the trace). */
  rawIndex(sample: number, outcome: TbOutcome | null = this.outcome): number {
    return sample + (outcome?.base ?? 0) - this.firstId
  }

  /**
   * The iCE40 simulator arrived: replay everything so far (it starts in the same power-up state).
   * `background`: replay at most one time slice now and the rest in later slices (long testbench runs).
   */
  attachIce(ice: Simulator, opts: { background?: boolean } = {}) {
    this.iceSim = ice
    this.iceRec = createShadowRecorder(ice, this.rec?.trace.signals ?? [], this.maxSamples)
    this.iceRec.sample()
    const status = this.drainIce(opts.background ? this.now() + this.sliceMs : Infinity)
    if (status === 'more') this.pump()
  }

  private applyIce(op: Action | { t: 'truncate'; index: number }) {
    const ice = this.iceSim!
    const rec = this.iceRec!
    if (op.t === 'truncate') {
      rec.truncate?.(op.index)
      const s = rec.snapshotAt?.(op.index)
      if (s) ice.restore?.(s)
    } else {
      applyAction(ice, op)
      rec.sample()
    }
  }

  /**
   * Apply queued operations to the iCE40 sim until `deadline`. 'blocked': waiting for the gate run
   * (the replay never gets ahead of it, so a cancelled run stops both at the same sample).
   */
  private drainIce(deadline: number): 'idle' | 'more' | 'blocked' {
    const ice = this.iceSim
    if (!ice) return 'idle'
    let changed: Run | null = null
    let status: 'idle' | 'more' | 'blocked' = 'idle'
    while (this.iceQueue.length) {
      const op = this.iceQueue[0]
      if (op.t !== 'tb') {
        this.applyIce(op)
        this.iceQueue.shift()
      } else {
        const run = op.run
        if (!op.runner) {
          op.runner = run.start(run.text, ice, this.iceRec!, {
            onCheck: () => run.iceOuts.push(ice.getOutputs()),
          })
        }
        const r = op.runner
        changed = run
        while (!r.done && r.taken < run.limit && this.now() < deadline)
          r.advance(Math.min(CHUNK, run.limit - r.taken))
        if (r.done || (run.final && r.taken >= run.limit)) {
          this.iceQueue.shift()
          this.finishIce(run, r)
        } else if (r.taken >= run.limit) {
          status = 'blocked'
          break
        }
      }
      if (this.now() >= deadline && this.iceQueue.length) {
        status = 'more'
        break
      }
    }
    if (changed && !changed.iceDone) {
      const r = (this.iceQueue[0] as { runner?: TbRunner }).runner
      if (r) this.update(changed, { ice: { state: 'running', cycles: r.cycles, totalCycles: r.totalCycles } })
    }
    if (!this.iceQueue.length && this.viewIndex !== null) this.restoreIce(this.viewIndex)
    return status
  }

  /** Keep replaying on the iCE40 sim in time slices until the queue is empty (or blocked on a run). */
  private pump() {
    if (this.pumping) return
    this.pumping = true
    void (async () => {
      try {
        while (this.iceSim && this.iceQueue.length) {
          await this.yieldFn()
          if (this.drainIce(this.now() + this.sliceMs) !== 'more') break
        }
      } finally {
        this.pumping = false
      }
    })()
  }

  private toIce(op: IceOp) {
    this.iceQueue.push(op)
    if (!this.iceSim) return
    // Usually the queue was empty: apply right away. While a long replay is in progress, the pump does it.
    if (this.iceQueue.length === 1 && op.t !== 'tb') this.drainIce(Infinity)
    else this.pump()
  }

  private restoreIce(i: number) {
    if (!this.iceReady) return
    const s = this.iceRec?.snapshotAt?.(i)
    if (s) this.iceSim?.restore?.(s)
  }

  /**
   * Show sample `i`: both simulators return to that moment. `i` at (or past) the latest sample = live.
   * Returns false when time travel isn't possible. Stops a testbench run in progress.
   */
  view(i: number): boolean {
    this.cancelRun()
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

  /**
   * Apply an action to both simulators and record a sample. While viewing the past, continue from there.
   * Stops a testbench run in progress (its results cover the checks so far).
   */
  perform(a: Action): PerformResult {
    this.cancelRun()
    const out: PerformResult = {}
    if (this.viewIndex !== null && this.rec?.truncate) {
      const i = this.viewIndex
      const dropped = this.length - 1 - i
      out.continuedFrom = { sample: i, cycle: this.rec.trace.samples[i]?.cycle ?? this.sim.cycle, dropped }
      this.rec.truncate(i)
      this.toIce({ t: 'truncate', index: i })
    }
    this.viewIndex = null
    const before = this.length
    applyAction(this.sim, a)
    this.rec?.sample()
    // A full trace drops its oldest sample: later ids move by one.
    if (this.rec) this.firstId += before + 1 - this.length
    this.toIce(a)
    return out
  }

  /** Stop the testbench run in progress (the iCE40 replay stops at the same sample). */
  cancelRun() {
    const run = this.active
    if (!run || run.final) return
    this.endGate(run, true)
  }

  /** Start a run: both simulators reset, the trace is replaced. Just an outcome when nothing ran. */
  private begin(text: string, start: StartTestbenchFn): Run | TbOutcome {
    this.cancelRun()
    this.live()
    const rec = this.rec ?? createShadowRecorder(this.sim, [])
    const gateOuts: Outs[] = []
    const gate = start(text, this.sim, rec, { onCheck: () => gateOuts.push(this.sim.getOutputs()) })
    gate.advance(1)
    if (gate.taken === 0) {
      // Nothing ran: leave both simulators and the trace alone.
      return { id: ++this.runSeq, gate: gate.result(), ice: { state: 'skipped' }, base: this.firstId }
    }
    const run: Run = {
      outcome: { id: ++this.runSeq, gate: gate.result(), ice: { state: 'pending' }, base: 0 },
      text,
      start,
      gate,
      gateOuts,
      iceOuts: [],
      limit: gate.taken,
      final: false,
      iceDone: false,
    }
    this.run = run
    this.firstId = 0
    // The run replaces everything the iCE40 sim had not caught up on (it resets and clears too).
    this.iceQueue = [{ t: 'tb', run }]
    if (gate.done) this.endGate(run, false)
    return run
  }

  private endGate(run: Run, cancelled: boolean) {
    run.final = true
    // Finished: the replay runs to its end too (checks after the last sample). Stopped: to the same sample.
    run.limit = run.gate.done ? Infinity : run.gate.taken
    if (this.active === run) this.active = null
    this.firstId = run.gate.taken - this.length
    const patch: Partial<TbOutcome> = { gate: run.gate.result(), base: this.firstId }
    if (cancelled && !run.gate.done) patch.cancelled = { line: run.gate.line, cycle: run.gate.cycles }
    this.update(run, patch)
    this.compare(run)
    if (this.iceSim) this.pump()
  }

  private finishIce(run: Run, r: TbRunner) {
    run.iceDone = true
    this.update(run, { ice: { state: 'done', result: r.result() } })
    this.compare(run)
  }

  /** Both results in: find the first check where outputs differ. */
  private compare(run: Run) {
    const { gate, ice } = run.outcome
    if (!run.final || ice.state !== 'done' || !gate.ok || !ice.result.ok) return
    const g = gate.checks
    const k = ice.result.checks
    let mismatch: TbMismatch | null = null
    for (let i = 0; i < Math.min(g.length, k.length); i++) {
      const same = (a: readonly Logic[] | undefined, b: readonly Logic[] | undefined) =>
        JSON.stringify(a) === JSON.stringify(b)
      const go = run.gateOuts[i] ?? {}
      const io = run.iceOuts[i] ?? {}
      const ports = Object.keys(go).filter((p) => !same(go[p], io[p]))
      const checked = !same(g[i].actual, k[i].actual) || g[i].pass !== k[i].pass
      if (!checked && !ports.length) continue
      const port = g[i].port
      mismatch = {
        check: i,
        line: g[i].line,
        cycle: g[i].cycle,
        port,
        ports: checked && !ports.includes(port) ? [port, ...ports] : ports,
        gate: g[i].actual,
        ice: k[i].actual,
      }
      break
    }
    this.update(run, { mismatch })
  }

  private update(run: Run, patch: Partial<TbOutcome>) {
    run.outcome = { ...run.outcome, ...patch }
    if (run === this.run) this.onOutcome?.(run.outcome)
  }

  /**
   * Run a testbench in one go (blocks until both simulators are done when the iCE40 sim is attached).
   * Returns the gate result; `outcome` has both.
   */
  runTestbench(text: string, run: RunTestbenchFn | StartTestbenchFn, resumable = false): TestbenchResult {
    const start = resumable ? (run as StartTestbenchFn) : fromRun(run as RunTestbenchFn)
    const r = this.begin(text, start)
    if (!('text' in r)) return r.gate
    r.gate.advance()
    if (!r.final) this.endGate(r, false)
    this.drainIce(Infinity)
    return r.outcome.gate
  }

  /**
   * Run a testbench in time slices, yielding to the event loop between them, so the page stays
   * responsive. Resolves when the gate run is done and the iCE40 sim (if attached) has caught up.
   * `signal` (or cancelRun, or any perform/view) stops it; the outcome then covers the checks so far.
   */
  async runTestbenchAsync(
    text: string,
    start: StartTestbenchFn,
    opts: { signal?: AbortSignal; onProgress?: (p: TbProgress) => void } = {},
  ): Promise<TbOutcome> {
    const r = this.begin(text, start)
    if (!('text' in r)) return r
    if (!r.final) this.active = r
    const onAbort = () => this.cancelRun()
    opts.signal?.addEventListener('abort', onAbort)
    try {
      for (;;) {
        const deadline = this.now() + this.sliceMs
        while (!r.final && this.now() < deadline) {
          if (opts.signal?.aborted) this.endGate(r, true)
          else if (r.gate.advance(CHUNK)) this.endGate(r, false)
          else r.limit = r.gate.taken
        }
        if (this.iceSim && !r.iceDone && this.run === r) this.drainIce(deadline + this.sliceMs / 2)
        const iceOp = this.iceQueue.find((o) => o.t === 'tb' && o.run === r) as
          { runner?: TbRunner } | undefined
        opts.onProgress?.({
          cycles: r.gate.cycles,
          totalCycles: r.gate.totalCycles,
          iceCycles: this.iceSim ? (r.iceDone ? r.gate.cycles : (iceOp?.runner?.cycles ?? 0)) : null,
        })
        if (r.final && (!this.iceSim || r.iceDone || this.run !== r || !iceOp)) break
        await this.yieldFn()
      }
    } finally {
      opts.signal?.removeEventListener('abort', onAbort)
      if (this.active === r) this.active = null
    }
    return r.outcome
  }
}
