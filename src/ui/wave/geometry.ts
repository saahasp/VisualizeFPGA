// Waveform geometry: per-signal segments for a window of samples, value formatting (hex/dec/state names),
// ruler ticks. Pure; x is in content pixels (sample i spans [i*px, (i+1)*px]).
//
// Step runs a whole clock period before a sample is taken, so a clock is always sampled low. In a Step
// sample (isStepSample) the clock is drawn synthetically: high for the first half of the column (rising
// edge at its left side), low for the second half. Signals with stepPhase 'fall' (negedge registers) change
// at the middle of the column, everything else at its left side.
import type { FsmInfo, Logic, Trace, TraceSignal } from '../../shared/types.ts'
import { isStepSample } from '../../shared/types.ts'

export type Radix = 'hex' | 'dec' | 'bin'

export interface BitSeg {
  x0: number
  x1: number
  v: Logic
}

export interface BusSeg {
  x0: number
  x1: number
  text: string
  /** Some bit is x. */
  unknown: boolean
}

/** code (MSB-first) -> state name, when `sig` is the state register of one of `fsms`. */
export function stateNamesFor(
  sig: TraceSignal,
  fsms: readonly FsmInfo[] | undefined,
): Map<string, string> | null {
  const fsm = fsms?.find((f) => f.name === sig.name && f.stateBits === sig.width)
  if (!fsm) return null
  return new Map(fsm.states.map((s) => [s.code, s.name ?? s.code]))
}

export function formatValue(v: readonly Logic[], radix: Radix, names?: Map<string, string> | null): string {
  if (v.length === 1) return v[0] === 'x' ? 'x' : String(v[0])
  const bin = [...v]
    .reverse()
    .map((b) => (b === 'x' ? 'x' : String(b)))
    .join('')
  if (names) return names.get(bin) ?? (bin.includes('x') ? 'x' : `?${bin}`)
  if (bin.includes('x')) return radix === 'bin' ? bin : 'x'
  if (radix === 'bin') return bin
  const n = parseInt(bin, 2)
  return radix === 'dec' ? String(n) : n.toString(16).toUpperCase()
}

const same = (a: readonly Logic[], b: readonly Logic[]) =>
  a.length === b.length && a.every((x, i) => x === b[i])

/** x where sample i's value starts for `sig`: mid-column for falling-edge signals in a Step sample. */
function startX(trace: Trace, sig: TraceSignal, i: number, px: number): number {
  return sig.stepPhase === 'fall' && isStepSample(trace.samples, i) ? (i + 0.5) * px : i * px
}

/**
 * Merged segments of signal `si` over samples [first, last). A clock signal (`clock` set) gets a
 * synthetic pulse in every Step sample: 1 over the first half of the column, its sampled value after.
 */
export function bitSegments(trace: Trace, si: number, first: number, last: number, px: number): BitSeg[] {
  const out: BitSeg[] = []
  const sig = trace.signals[si]
  const add = (x0: number, x1: number, v: Logic) => {
    const prev = out[out.length - 1]
    if (prev && prev.v === v) prev.x1 = x1
    else {
      if (prev) prev.x1 = x0
      out.push({ x0, x1, v })
    }
  }
  const start = Math.max(0, first)
  for (let i = start; i < Math.min(last, trace.samples.length); i++) {
    const v = trace.samples[i].values[si][0] ?? 'x'
    if (sig.clock && sig.width === 1 && isStepSample(trace.samples, i)) {
      add(i * px, (i + 0.5) * px, 1)
      add((i + 0.5) * px, (i + 1) * px, v)
    } else add(i === start ? i * px : startX(trace, sig, i, px), (i + 1) * px, v)
  }
  return out
}

export interface ClockEdge {
  x: number
  rise: boolean
  /** The edge the clock's flip-flops react to (TraceSignal.clock); false for 'unknown'. */
  active: boolean
}

/** Edges of a clock's drawn wave (from bitSegments), each marked active or not. */
export function clockEdges(segs: readonly BitSeg[], clock: TraceSignal['clock']): ClockEdge[] {
  const out: ClockEdge[] = []
  for (let k = 1; k < segs.length; k++) {
    const a = segs[k - 1].v
    const b = segs[k].v
    if (a === 'x' || b === 'x' || a === b) continue
    const rise = b === 1
    const active = clock === 'both' || (rise ? clock === 'posedge' : clock === 'negedge')
    out.push({ x: segs[k].x0, rise, active })
  }
  return out
}

export function busSegments(
  trace: Trace,
  si: number,
  first: number,
  last: number,
  px: number,
  radix: Radix,
  names?: Map<string, string> | null,
): BusSeg[] {
  const out: BusSeg[] = []
  const sig = trace.signals[si]
  let prevV: readonly Logic[] | null = null
  for (let i = Math.max(0, first); i < Math.min(last, trace.samples.length); i++) {
    const v = trace.samples[i].values[si]
    if (prevV && same(prevV, v)) out[out.length - 1].x1 = (i + 1) * px
    else {
      const x0 = prevV ? startX(trace, sig, i, px) : i * px
      if (prevV) out[out.length - 1].x1 = x0
      out.push({ x0, x1: (i + 1) * px, text: formatValue(v, radix, names), unknown: v.includes('x') })
    }
    prevV = v
  }
  return out
}

/** SVG path of a 1-bit wave (x-segments are left out: they are drawn as red bands). */
export function bitPath(segs: readonly BitSeg[], top: number, h: number): string {
  const hi = top + 3
  const lo = top + h - 3
  let d = ''
  let lastY: number | null = null
  for (const s of segs) {
    if (s.v === 'x') {
      lastY = null
      continue
    }
    const y = s.v === 1 ? hi : lo
    d += lastY === null ? `M${s.x0},${y}` : `L${s.x0},${lastY}L${s.x0},${y}`
    d += `L${s.x1},${y}`
    lastY = y
  }
  return d
}

/** Hexagon-ish outline of a bus segment (slanted value changes). */
export function busShape(s: BusSeg, top: number, h: number): string {
  const m = top + h / 2
  const e = Math.min(3, (s.x1 - s.x0) / 2)
  return `M${s.x0},${m}L${s.x0 + e},${top + 2}L${s.x1 - e},${top + 2}L${s.x1},${m}L${s.x1 - e},${top + h - 2}L${s.x0 + e},${top + h - 2}Z`
}

/** Ruler ticks at cycle boundaries; labels thinned so they stay >= minGap px apart. */
export function rulerTicks(trace: Trace, first: number, last: number, px: number, minGap = 44) {
  const ticks: { x: number; label: string | null; major: boolean }[] = []
  let lastLabelX = -Infinity
  for (let i = Math.max(0, first); i < Math.min(last, trace.samples.length); i++) {
    const c = trace.samples[i].cycle
    const major = i === 0 || trace.samples[i - 1].cycle !== c
    if (!major && px < 6) continue
    const x = i * px
    const label = major && x - lastLabelX >= minGap ? String(c) : null
    if (label) lastLabelX = x
    ticks.push({ x, label, major })
  }
  return ticks
}

export const sampleAt = (x: number, px: number, n: number) => Math.max(0, Math.min(n - 1, Math.floor(x / px)))
