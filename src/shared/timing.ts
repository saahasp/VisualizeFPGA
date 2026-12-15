// Phase 10: nextpnr timing reports (SPEC.md § Phase 10). Owned by the lead. Pure: Node, worker and UI.
import { parseSrc } from './hierarchy.ts'
import type { PathKind, PlacedDesign, TimingPath, TimingPin, TimingReport, TimingStep } from './types.ts'
import { YOSYS_INPUT_FILE } from './yosys.ts'

/** Raw `nextpnr --report` JSON (only the parts we read). Verified with @yowasp/nextpnr-ice40 0.11. */
interface RawPin {
  cell: string
  port: string
  loc: [number, number]
}
interface RawStep {
  type: string
  delay: number
  from: RawPin
  to: RawPin
  net?: string
  sources?: string[]
}
interface RawReport {
  fmax?: Record<string, { achieved: number; constraint: number }>
  critical_paths?: { from: string; to: string; path: RawStep[] }[]
}

const STEP_TYPES = new Set<TimingStep['type']>(['source', 'clk-to-q', 'logic', 'routing', 'setup'])

/** "clk$SB_IO_IN_$glb_clk" -> "clk" when that is one of the user's ports; otherwise the net name. */
export function clockPort(net: string, ports: readonly string[]): string {
  const base = net.split('$')[0]
  return ports.includes(base) ? base : net
}

/** "posedge clk$SB_IO_IN_$glb_clk" -> the net; "<async>" -> null. */
function clockNet(endpoint: string): string | null {
  const m = /^(?:posedge|negedge) (.+)$/.exec(endpoint)
  return m ? m[1] : null
}

function pin(p: RawPin): TimingPin {
  return { cell: p.cell, port: p.port, loc: [p.loc[0], p.loc[1]] }
}

/** Lines in the user's file (design.sv) only; nextpnr also lists Yosys library files. */
function designLines(sources: readonly string[] | undefined): number[] {
  const lines = new Set<number>()
  for (const s of sources ?? []) {
    if (!s.startsWith(`${YOSYS_INPUT_FILE}:`)) continue
    for (const r of parseSrc(s)) for (let l = r.line; l <= (r.endLine ?? r.line); l++) lines.add(l)
  }
  return [...lines].sort((a, b) => a - b)
}

/**
 * Convert nextpnr's `--report` JSON. `ports`: the user's port names (PlacedDesign.portOrder), used to name
 * clocks. Throws if `raw` isn't a report.
 */
export function parseTimingReport(raw: unknown, ports: readonly string[]): TimingReport {
  const r = raw as RawReport
  if (!r || typeof r !== 'object' || !Array.isArray(r.critical_paths)) {
    throw new Error('not a nextpnr timing report (no critical_paths)')
  }
  const clocks = Object.entries(r.fmax ?? {})
    .map(([net, f]) => ({
      port: clockPort(net, ports),
      net,
      fmaxMHz: f.achieved,
      constraintMHz: f.constraint,
    }))
    .sort((a, b) => a.fmaxMHz - b.fmaxMHz)
  const paths: TimingPath[] = r.critical_paths.map((cp) => {
    const fromClk = clockNet(cp.from)
    const toClk = clockNet(cp.to)
    const kind: PathKind = fromClk ? (toClk ? 'reg-to-reg' : 'reg-to-out') : toClk ? 'in-to-reg' : 'in-to-out'
    const clk = fromClk ?? toClk
    const steps: TimingStep[] = cp.path.map((s) => {
      if (!STEP_TYPES.has(s.type as TimingStep['type'])) throw new Error(`unknown timing step type ${s.type}`)
      const step: TimingStep = {
        type: s.type as TimingStep['type'],
        delayNs: s.delay,
        from: pin(s.from),
        to: pin(s.to),
        lines: designLines(s.sources),
      }
      if (s.net !== undefined) step.net = s.net
      return step
    })
    const lines = [...new Set(steps.flatMap((s) => s.lines))].sort((a, b) => a - b)
    return {
      kind,
      clock: clk ? clockPort(clk, ports) : null,
      delayNs: steps.reduce((t, s) => t + s.delayNs, 0),
      steps,
      lines,
    }
  })
  paths.sort((a, b) => b.delayNs - a.delayNs)
  return { clocks, paths }
}

/**
 * The path that limits the design: the slowest reg-to-reg path if there is a clock, else the slowest path.
 * undefined if the report has no paths.
 */
export function criticalPath(report: TimingReport): TimingPath | undefined {
  return report.paths.find((p) => p.kind === 'reg-to-reg') ?? report.paths[0]
}

/** Where the time goes: logic (LUTs, carry, clk-to-q, setup, input pins) vs routing (wires). */
export function pathBreakdown(path: TimingPath): { logicNs: number; routingNs: number } {
  let logicNs = 0
  let routingNs = 0
  for (const s of path.steps) {
    if (s.type === 'routing') routingNs += s.delayNs
    else logicNs += s.delayNs
  }
  return { logicNs, routingNs }
}

/** What to highlight in the chip view: the cells and the nets (PlacedNet.name) on `path`. */
export function chipPathHighlight(
  design: PlacedDesign,
  path: TimingPath,
): { cells: Set<string>; nets: Set<string> } {
  const known = new Set(design.cells.map((c) => c.name))
  const netNames = new Set(design.nets.map((n) => n.name))
  const cells = new Set<string>()
  const nets = new Set<string>()
  for (const s of path.steps) {
    for (const c of [s.from.cell, s.to.cell]) if (known.has(c)) cells.add(c)
    if (s.net !== undefined && netNames.has(s.net)) nets.add(s.net)
  }
  return { cells, nets }
}
