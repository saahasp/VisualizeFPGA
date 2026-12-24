// Waveform recording (Phase 4): sample every port and user-named wire of the gate-level netlist after
// every simulator action, and export the result as VCD.
import type {
  Bit,
  CreateTraceRecorderFn,
  Logic,
  SimSnapshot,
  Trace,
  TraceRecorder,
  TraceSample,
  TraceSignal,
} from '../../shared/types.ts'
import { isStepSample } from '../../shared/types.ts'
import { analyzeClocks } from './clocks.ts'

const DEFAULT_MAX_SAMPLES = 10_000

/** VCD identifier for signal `i`: base-94 over the printable ASCII range '!'..'~'. */
export function vcdId(i: number): string {
  let id = ''
  do {
    id += String.fromCharCode(33 + (i % 94))
    i = Math.floor(i / 94)
  } while (i > 0)
  return id
}

const constValue = (b: Bit): Logic => (b === '0' ? 0 : b === '1' ? 1 : 'x')

/** VCD value change for one signal: "1!" for 1 bit, "b0101 !" (MSB first) for vectors. */
function vcdValue(value: Logic[], id: string): string {
  const ch = (v: Logic) => (v === 'x' ? 'x' : String(v))
  if (value.length === 1) return `${ch(value[0])}${id}`
  return `b${value.map(ch).reverse().join('')} ${id}`
}

/** VCD reference names can't contain whitespace. */
const vcdName = (name: string) => name.replace(/\s+/g, '_')

export const createTraceRecorder: CreateTraceRecorderFn = (sim, netlist, top, opts = {}) => {
  const mod = netlist.modules[top]
  if (!mod) throw new Error(`Module "${top}" not found in netlist`)
  const maxSamples = Math.max(1, opts.maxSamples ?? DEFAULT_MAX_SAMPLES)

  // Ports in the simulator's (declaration) order, then user-named wires that are not ports.
  // Clock inputs get `clock` (their active edge); signals that settle at the falling edge `stepPhase`.
  const clocks = analyzeClocks(mod, sim.ports)
  const signals: TraceSignal[] = []
  const add = (s: TraceSignal) => {
    const clock = clocks.clockOf.get(s.name)
    if (s.kind === 'input' && clock) s.clock = clock
    else if (clocks.fallsOn(s.bits)) s.stepPhase = 'fall'
    signals.push(s)
  }
  for (const p of sim.ports) {
    const port = mod.ports[p.name]
    if (!port) continue
    const kind = port.direction === 'output' ? 'output' : 'input'
    add({ name: p.name, width: port.bits.length, kind, bits: port.bits })
  }
  for (const [name, n] of Object.entries(mod.netnames)) {
    if (n.hide_name || name in mod.ports) continue
    add({ name, width: n.bits.length, kind: 'internal', bits: n.bits })
  }
  /** Per clock signal: which bits Step toggles (PortInfo.clockBits when present, else all). */
  const clockMask = signals.map((s) => {
    if (!s.clock) return null
    const only = (sim.ports.find((p) => p.name === s.name) as { clockBits?: number[] } | undefined)?.clockBits
    return s.bits.map((_, i) => !only || only.includes(i))
  })

  let samples: TraceSample[] = []
  /** Phase 8: simulator state at each sample (same indices as `samples`). */
  let snapshots: (SimSnapshot | undefined)[] = []
  let trace: Trace = { signals, samples }

  const recorder: TraceRecorder = {
    get trace() {
      return trace
    },

    sample() {
      const values = sim.getWireValues()
      const sample: TraceSample = {
        cycle: sim.cycle,
        values: signals.map((s) =>
          s.bits.map((b) => (typeof b === 'number' ? (values.get(b) ?? 'x') : constValue(b))),
        ),
      }
      const keep =
        samples.length >= maxSamples ? samples.slice(samples.length - maxSamples + 1) : samples.slice()
      keep.push(sample)
      samples = keep
      // Snapshots are private, so this array can be updated in place.
      if (snapshots.length >= maxSamples) snapshots.splice(0, snapshots.length - maxSamples + 1)
      snapshots.push(sim.snapshot?.())
      trace = { signals, samples }
    },

    clear() {
      samples = []
      snapshots = []
      trace = { signals, samples }
    },

    snapshotAt(index) {
      return Number.isInteger(index) && index >= 0 ? snapshots[index] : undefined
    },

    truncate(index) {
      const n = Number.isInteger(index) ? Math.max(0, Math.min(samples.length, index + 1)) : samples.length
      samples = samples.slice(0, n)
      snapshots.length = n
      trace = { signals, samples }
    },

    toVcd() {
      // Time: each sample spans 2 units. A Step sample (sim.cycle advanced) shows its clock period as
      // real edges: clocks go high at 2t (posedge; posedge registers change here) and back to their sampled
      // value at 2t+1 (negedge; negedge registers and logic reading the clock change here).
      const ids = signals.map((_, i) => vcdId(i))
      const lines = [
        '$version FPGA Visualizer $end',
        '$comment Synthetic time: the simulator is cycle-based, not timed. Each sample (one per Step or ' +
          'input change) spans 2 time units starting at 2 * sample index. In a Step sample the clock is ' +
          'driven high at 2t and low at 2t+1, as Step does; values that settle on the falling edge change ' +
          'at 2t+1, all others at 2t. $end',
        '$timescale 1ns $end',
        `$scope module ${vcdName(top)} $end`,
        ...signals.map(
          (s, i) =>
            `$var wire ${s.width} ${ids[i]} ${vcdName(s.name)}${s.width > 1 ? ` [${s.width - 1}:0]` : ''} $end`,
        ),
        '$upscope $end',
        '$enddefinitions $end',
      ]
      let prev: string[] | undefined
      /** Emit the signals whose value differs from `prev` at time `t` (and update `prev`). */
      const emit = (t: number, now: (string | undefined)[]) => {
        const changed: string[] = []
        now.forEach((v, i) => {
          if (v !== undefined && v !== prev![i]) {
            changed.push(v)
            prev![i] = v
          }
        })
        if (changed.length > 0) lines.push(`#${t}`, ...changed)
      }
      samples.forEach((sample, t) => {
        const now = sample.values.map((v, i) => vcdValue(v, ids[i]))
        if (!prev) {
          lines.push(`#${2 * t}`, '$dumpvars', ...now, '$end')
          prev = now
        } else if (isStepSample(samples, t)) {
          const high = sample.values.map((v, i) => {
            const mask = clockMask[i]
            if (mask)
              return vcdValue(
                v.map((b, k) => (mask[k] ? 1 : b)),
                ids[i],
              )
            return signals[i].stepPhase === 'fall' ? undefined : now[i]
          })
          emit(2 * t, high)
          emit(2 * t + 1, now)
        } else emit(2 * t, now)
      })
      return lines.join('\n') + '\n'
    },
  }
  return recorder
}
