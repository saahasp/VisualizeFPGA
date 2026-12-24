// Phase 10 glue for the Timing panel: summary text, step rows, path labels. Pure (tested in timingView.test.ts).
// The timing numbers themselves come from src/shared/timing.ts; nothing here recomputes them.
import { ICE40_DEVICE } from '../../shared/ice40.ts'
import { chipPathHighlight, criticalPath, pathBreakdown } from '../../shared/timing.ts'
import type {
  BitId,
  GateDepthReport,
  GatePath,
  PathKind,
  PlacedDesign,
  SynthError,
  TimingPath,
  TimingReport,
  TimingStep,
  YosysModule,
} from '../../shared/types.ts'

/** The reference clock: the iCEstick's 12 MHz oscillator. */
export const BOARD_MHZ = 12

export const KIND_LABEL: Record<PathKind, string> = {
  'reg-to-reg': 'register → register',
  'in-to-reg': 'input → register',
  'reg-to-out': 'register → output',
  'in-to-out': 'input → output',
}

const ns = (v: number) => v.toFixed(2)
const ns1 = (v: number) => v.toFixed(1)

export interface FpgaSummary {
  /**
   * Headline, e.g. "Est. Fmax 154 MHz", "Register → output 1.13 ns" (registers but no reg-to-reg path) or
   * "Input → output 6.12 ns" (combinational). Without Fmax the delay is always that of `path`, named by its kind.
   */
  headline: string
  /** e.g. "critical path: register → register 6.49 ns, 3.4 logic + 3.1 routing". */
  detail: string
  /** e.g. "12.8× the 12 MHz reference clock frequency"; null without an Fmax. */
  headroom: string | null
  /** The design can't run at the reference clock. */
  tooSlow: boolean
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** Tooltip for the Fmax headline: what the number is (and isn't). */
export const FMAX_NOTE =
  'Estimated by nextpnr for this placement: 1 / the slowest register → register path. ' +
  'A frequency ratio is not a measure of throughput or latency.'

/**
 * Summary of nextpnr's report; `path` is the path to describe (default: the critical one). The delay shown
 * and the label next to it always come from the same path. "No clock" only when no reported path touches a
 * register (every path is input → output).
 */
export function fpgaSummary(report: TimingReport, path = criticalPath(report)): FpgaSummary | null {
  if (!path) return null
  const { logicNs, routingNs } = pathBreakdown(path)
  const split = `${ns1(logicNs)} logic + ${ns1(routingNs)} routing`
  const pathText = `${KIND_LABEL[path.kind]} ${ns(path.delayNs)} ns`
  const clock = report.clocks[0]
  if (!clock) {
    const registers = report.paths.some((p) => p.kind !== 'in-to-out')
    return {
      headline: `${capitalize(KIND_LABEL[path.kind])} ${ns(path.delayNs)} ns`,
      detail: registers
        ? `${split} · No register-to-register Fmax reported`
        : `${split}; combinational (no registers), so no clock and no Fmax`,
      headroom: null,
      tooSlow: false,
    }
  }
  const ratio = clock.fmaxMHz / BOARD_MHZ
  const critical = path === criticalPath(report) && path.kind === 'reg-to-reg'
  return {
    headline: `Est. Fmax ${Math.round(clock.fmaxMHz)} MHz`,
    detail: `${critical ? 'critical path: ' : ''}${pathText}, ${split}`,
    headroom:
      ratio >= 1
        ? `${ratio.toFixed(1)}× the ${BOARD_MHZ} MHz reference clock frequency`
        : `below the ${BOARD_MHZ} MHz reference clock frequency (needs ${ns1(1000 / BOARD_MHZ)} ns per tick)`,
    tooSlow: ratio < 1,
  }
}

export interface StepRow {
  index: number
  type: TimingStep['type']
  /** 'logic' or 'routing': the color of the delay bar (pathBreakdown's split). */
  bar: 'logic' | 'routing'
  delayNs: number
  /** Bar width, 0..1 of the slowest step. */
  frac: number
  net?: string
  /** The cell to select when the step is clicked, and its tile. */
  cell: string
  /** That cell's number on the chip (1-based, order of first appearance; same as chipHighlight). */
  cellNo: number
  loc: [number, number]
  lines: number[]
}

export const STEP_LABEL: Record<TimingStep['type'], string> = {
  source: 'input pin',
  'clk-to-q': 'clock → Q',
  logic: 'logic',
  routing: 'wire',
  setup: 'setup',
}

/** The cells a path passes through, in order of first appearance. */
function cellOrder(path: TimingPath): string[] {
  const out: string[] = []
  for (const s of path.steps) for (const c of [s.from.cell, s.to.cell]) if (!out.includes(c)) out.push(c)
  return out
}

export function stepRows(path: TimingPath): StepRow[] {
  const order = cellOrder(path)
  const max = Math.max(1e-9, ...path.steps.map((s) => s.delayNs))
  return path.steps.map((s, index) => {
    // A wire leads to the cell it feeds; every other step happens inside one cell.
    const pin = s.type === 'routing' || s.type === 'setup' ? s.to : s.from
    const row: StepRow = {
      index,
      type: s.type,
      bar: s.type === 'routing' ? 'routing' : 'logic',
      delayNs: s.delayNs,
      frac: s.delayNs / max,
      cell: pin.cell,
      cellNo: order.indexOf(pin.cell) + 1,
      loc: pin.loc,
      lines: s.lines,
    }
    if (s.net !== undefined) row.net = s.net
    return row
  })
}

/** What the chip view lights up: the path's cells in order (numbered 1, 2, …) and its routed nets. */
export interface ChipPathHighlight {
  cells: string[]
  nets: ReadonlySet<string>
}

export function chipHighlight(design: PlacedDesign, path: TimingPath): ChipPathHighlight {
  const { cells, nets } = chipPathHighlight(design, path)
  // Every reported cell is placed (tested), so these numbers match stepRows' cellNo.
  return { cells: cellOrder(path).filter((c) => cells.has(c)), nets }
}

/** The gate path's cells and nets, for the gate view. */
export function gateHighlight(path: GatePath): { cells: ReadonlySet<string>; bits: ReadonlySet<BitId> } {
  return { cells: new Set(path.cells), bits: new Set(path.bits) }
}

/** A register's name: the user-visible net on its Q output (e.g. "count[2]"), else "a register". */
function regName(mod: YosysModule, cell: string): string {
  const q = mod.cells[cell]?.connections.Q?.[0]
  if (typeof q === 'number') {
    for (const [name, n] of Object.entries(mod.netnames)) {
      if (n.hide_name) continue
      const i = n.bits.indexOf(q)
      if (i >= 0) return n.bits.length > 1 ? `${name}[${i}]` : name
    }
  }
  return 'a register'
}

export function gateEndLabel(mod: YosysModule | undefined, end: GatePath['from']): string {
  if ('cell' in end) return mod ? regName(mod, end.cell) : 'a register'
  const w = mod?.ports[end.port]?.bits.length ?? 1
  return w > 1 ? `${end.port}[${end.bit}]` : end.port
}

/** "Deepest logic: 9 gates (a[0] → x[3])". */
export function gateSummary(mod: YosysModule | undefined, path: GatePath): string {
  const n = path.cells.length
  return `${n} gate${n === 1 ? '' : 's'} (${gateEndLabel(mod, path.from)} → ${gateEndLabel(mod, path.to)})`
}

/** The FPGA path of `kind`, else the critical one. */
export function pickFpgaPath(
  report: TimingReport | undefined,
  kind: PathKind | null,
): TimingPath | undefined {
  if (!report) return undefined
  return (kind && report.paths.find((p) => p.kind === kind)) || criticalPath(report)
}

/** The gate path of `kind`, else the deepest. */
export function pickGatePath(report: GateDepthReport | null, kind: PathKind | null): GatePath | undefined {
  if (!report) return undefined
  return (kind && report.paths.find((p) => p.kind === kind)) || report.paths[0]
}

const SITE_LABEL: Record<string, string> = {
  ICESTORM_LC: `logic cells than the chip's ${ICE40_DEVICE.logicCells}`,
  SB_IO: 'I/O pins than the chip has',
  SB_GB: 'global (clock) buffers than the chip has',
}

/**
 * Why place & route failed, in plain words. Classified errors (`kind`) already are; for others, nextpnr's
 * messages name long internal cells, so known ones are rephrased and the rest shortened.
 */
export function pnrFailureReason(errors: readonly SynthError[]): string {
  const classified = errors.find((e) => e.kind)
  if (classified) return classified.message
  const messages = errors.map((e) => e.message)
  for (const m of messages) {
    const full = /no BELs remaining to implement cell type '([^']+)'/.exec(m)
    if (full)
      return `Doesn't fit: the design needs more ${SITE_LABEL[full[1]] ?? `${full[1]} sites than the chip has`}.`
    if (/fail(ed)? to route|routing failed/i.test(m))
      return "Couldn't route: the chip ran out of wires between cells."
  }
  const first = messages[0] ?? 'Place & route failed'
  return first.length > 160 ? `${first.slice(0, 157)}…` : first
}
