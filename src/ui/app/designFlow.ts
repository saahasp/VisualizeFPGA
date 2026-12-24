// The synthesis -> place & route / FSM-D analysis flow, without React: each stage turns an engine result
// (or a bundled precomputed one) into what the app shows. useDesignFlow.ts adds the state and the
// "a newer request replaced this one" checks. Engine calls are injectable, so the stages run in tests.
import type { SvFrontend } from '../../shared/yosys.ts'
import type {
  AnalysisResult,
  AnalyzeDesignFn,
  CreateSimulatorFn,
  CreateTraceRecorderFn,
  DesignAnalysis,
  HierarchyNode,
  PlacedDesign,
  PlaceAndRouteFn,
  PnrResult,
  Simulator,
  SynthError,
  SynthesizeFn,
  YosysNetlist,
} from '../../shared/types.ts'
import type { PrecomputedResults } from '../../shared/precomputed.ts'
import { loadExampleLayout } from '../render/exampleLayouts.ts'
import { seedLayout } from '../render/layout.ts'
import {
  analyzeDesign,
  createIce40Simulator,
  createSimulator,
  createTraceRecorder,
  placeAndRoute,
  synthesize,
} from './engine.ts'
import { planFlows, type FlowRequest } from './flows.ts'
import type { ShareFrontend } from './shareLink.ts'
import { pickHierarchy } from './sourceLink.ts'
import { MAX_SAMPLES, Timeline } from './timeline.ts'

export interface Design {
  netlist: YosysNetlist
  top: string
  sim: Simulator
  /** The source this netlist was synthesized from (source links are only valid while it's unchanged). */
  source: string
  /** Normalized module tree (flat designs: top node only). */
  hierarchy: HierarchyNode
}

export interface Chip {
  design: PlacedDesign
  /** null when the design has cells the iCE40 simulator can't model (design.unsimulated). */
  sim: Simulator | null
}

/** Which frontend a successful flow used, and the preferred frontend's errors if it fell back. */
export interface FlowInfo {
  frontend?: SvFrontend
  warnings: SynthError[]
  /** Shown from bundled example results (Phase 7), no tool ran. */
  precomputed?: boolean
}

export type PnrState =
  | { status: 'idle' }
  | { status: 'running' }
  | ({ status: 'ok' } & FlowInfo)
  | { status: 'failed'; errors: SynthError[] }

export type AnalysisState =
  | { status: 'idle' }
  | { status: 'running' }
  | ({ status: 'ok'; analysis: DesignAnalysis } & FlowInfo)
  | { status: 'failed'; errors: SynthError[] }

export const flowInfo = (r: {
  frontend?: SvFrontend
  warnings?: SynthError[]
  precomputed?: boolean
}): FlowInfo => ({
  frontend: r.frontend,
  warnings: r.warnings ?? [],
  precomputed: r.precomputed,
})

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** The engine calls the flow makes (tests replace some of them). */
export interface FlowEngine {
  synthesize: SynthesizeFn
  placeAndRoute: PlaceAndRouteFn
  analyzeDesign: AnalyzeDesignFn
  createSimulator: CreateSimulatorFn
  createTraceRecorder: CreateTraceRecorderFn
  createIce40Simulator: (design: PlacedDesign) => Simulator
}

export const ENGINE: FlowEngine = {
  synthesize,
  placeAndRoute,
  analyzeDesign,
  createSimulator,
  createTraceRecorder,
  createIce40Simulator,
}

export type SynthStage = {
  log: string
  info: FlowInfo
  /** A real tool ran (so Yosys is downloaded and ready), even if synthesis then failed. */
  ranTool: boolean
} & (
  | { ok: false; errors: SynthError[] }
  | {
      ok: true
      design: Design
      timeline: Timeline
      /** Bundled results for the later stages (unedited example with default options). */
      pre?: PrecomputedResults
    }
)

/**
 * Synthesize `src` (or take an example's bundled results) and build the gate-level simulator, waveform
 * recorder and timeline. Rejects only when the engine crashes.
 */
export async function synthStage(src: string, req: FlowRequest, engine = ENGINE): Promise<SynthStage> {
  // Unedited example with default options: bundled results, no WASM needed (Phase 7).
  const plan = planFlows(src, req)
  const pre = plan.kind === 'precomputed' ? plan.results : undefined
  const r = pre ? pre.synth : await engine.synthesize(src, req.top, { frontend: req.frontend })
  const ranTool = !pre
  if (!r.ok) {
    const errors = r.errors.length ? r.errors : [{ message: 'Synthesis failed (no error message)' }]
    return { ok: false, log: r.log, info: { warnings: [] }, errors, ranTool }
  }
  const info = flowInfo(r)
  let sim: Simulator
  try {
    sim = engine.createSimulator(r.netlist, r.top)
  } catch (e) {
    return { ok: false, log: r.log, info, errors: [{ message: `Simulator: ${errorMessage(e)}` }], ranTool }
  }
  let rec = null
  try {
    rec = engine.createTraceRecorder(sim, r.netlist, r.top, { maxSamples: MAX_SAMPLES })
  } catch (e) {
    console.error('Trace recorder failed', e)
  }
  const timeline = new Timeline(sim, rec)
  const hierarchy = pickHierarchy(r, src)
  // Bundled example: its stored gate layout too, so the first paint needs no ELK download.
  const stored = pre ? loadExampleLayout(r.top) : undefined
  if (stored) seedLayout(r.netlist.modules[r.top], { hierarchy }, stored)
  return {
    ok: true,
    log: r.log,
    info,
    design: { netlist: r.netlist, top: r.top, sim, source: src, hierarchy },
    timeline,
    pre,
    ranTool,
  }
}

export interface PnrStage {
  log: string
  state: Extract<PnrState, { status: 'ok' | 'failed' }>
  /** Set when placement succeeded (its sim is null for designs the iCE40 simulator can't model). */
  chip: Chip | null
}

/** Place & route for the iCE40 (or the bundled result), and the iCE40 simulator when it can model it. */
export async function pnrStage(
  src: string,
  top: string,
  frontend: ShareFrontend,
  pre?: PnrResult,
  engine = ENGINE,
): Promise<PnrStage> {
  const r = pre ?? (await engine.placeAndRoute(src, top, { frontend }))
  if (!r.ok) {
    const errors = r.errors.length ? r.errors : [{ message: 'Place & route failed' }]
    return { log: r.log, state: { status: 'failed', errors }, chip: null }
  }
  // Unsimulatable cells (e.g. block RAM): still show the placement and timing, without values.
  const ice = r.design.unsimulated ? null : engine.createIce40Simulator(r.design)
  return { log: r.log, state: { status: 'ok', ...flowInfo(r) }, chip: { design: r.design, sim: ice } }
}

export interface AnalysisStage {
  log: string
  state: Extract<AnalysisState, { status: 'ok' | 'failed' }>
}

/** Word-level FSM-D analysis (or the bundled result); failures only affect the FSM-D tab. */
export async function analysisStage(
  src: string,
  top: string,
  frontend: ShareFrontend,
  pre?: AnalysisResult,
  engine = ENGINE,
): Promise<AnalysisStage> {
  const r = pre ?? (await engine.analyzeDesign(src, top, { frontend }))
  if (r.ok) return { log: r.log, state: { status: 'ok', analysis: r.analysis, ...flowInfo(r) } }
  const errors = r.errors.length ? r.errors : [{ message: 'FSM-D analysis failed' }]
  return { log: r.log, state: { status: 'failed', errors } }
}

/** Every error to list: synthesis/simulator ones, then the P&R and FSM-D failures (prefixed). */
export function allFlowErrors(errors: SynthError[], pnr: PnrState, analysis: AnalysisState): SynthError[] {
  return [
    ...errors,
    ...(pnr.status === 'failed' ? pnr.errors.map((e) => ({ ...e, message: `[P&R] ${e.message}` })) : []),
    ...(analysis.status === 'failed'
      ? analysis.errors.map((e) => ({ ...e, message: `[FSM-D] ${e.message}` }))
      : []),
  ]
}

/** Fallback notes (e.g. slang's errors when read_verilog was used instead). */
export function allFlowWarnings(synthInfo: FlowInfo, pnr: PnrState, analysis: AnalysisState): SynthError[] {
  return [
    ...synthInfo.warnings,
    ...(pnr.status === 'ok' ? pnr.warnings.map((e) => ({ ...e, message: `[P&R] ${e.message}` })) : []),
    ...(analysis.status === 'ok'
      ? analysis.warnings.map((e) => ({ ...e, message: `[FSM-D] ${e.message}` }))
      : []),
  ]
}

export const USED_LABEL: Record<SvFrontend, string> = { slang: 'slang', verilog: 'read_verilog' }

export interface ParsedByBadge {
  text: string
  fallback: boolean
  title: string
}

/** "Parsed by" badge: the gate synthesis frontend; the tooltip lists every flow. */
export function parsedByBadge(
  hasDesign: boolean,
  synthInfo: FlowInfo,
  pnr: PnrState,
  analysis: AnalysisState,
): ParsedByBadge | null {
  if (!hasDesign) return null
  const flows: [string, FlowInfo | null][] = [
    ['Gates', synthInfo],
    ['FPGA', pnr.status === 'ok' ? pnr : null],
    ['FSM-D', analysis.status === 'ok' ? analysis : null],
  ]
  const lines = flows
    .filter(([, f]) => f?.frontend)
    .map(
      ([n, f]) =>
        `${n}: ${USED_LABEL[f!.frontend!]}${f!.warnings.length ? ' (fallback)' : ''}${
          f!.precomputed ? ' (precomputed example)' : ''
        }`,
    )
  const fallback = flows.some(([, f]) => f && f.warnings.length > 0)
  const fe = synthInfo.frontend
  if (!fe) return null // latest synthesis failed: the diagram is stale, don't claim it parsed
  return {
    text: USED_LABEL[fe],
    fallback,
    title:
      `Parsed by\n${lines.join('\n')}${fallback ? '\nThe preferred parser failed; see the warnings.' : ''}` +
      (synthInfo.precomputed
        ? '\nPrecomputed example: shown from bundled results. Edit the code or change the parser to run Yosys.'
        : ''),
  }
}
