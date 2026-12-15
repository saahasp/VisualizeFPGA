// Phase 7: show bundled examples instantly. Owned by the lead; change only via the lead.
// Every example ships with fixtures made by the same scripts the engine runs (scripts/gen-fixtures.ts),
// plus tests/fixtures/meta.json recording which frontend each flow used and its warnings, taken from
// the engine's own cores with default options. So for an unedited example with default options, these
// results are what synthesize/placeAndRoute/analyzeDesign would return; the UI can show them before
// Yosys has even downloaded.
import type { Example } from './examples.ts'
import type { AnalysisResult, FlowOptions, PnrResult, SynthResult } from './types.ts'

type Ok<R> = Extract<R, { ok: true }>

export interface PrecomputedResults {
  synth: Ok<SynthResult>
  pnr: Ok<PnrResult>
  analysis: Ok<AnalysisResult>
}

/** Log text for precomputed results (no tool ran). */
export const PRECOMPUTED_LOG = '(Precomputed example: shown from bundled results; Yosys was not run.)\n'

/**
 * The example whose results may stand in for a real run of `source`, or undefined.
 * Rules: source identical to the example (byte for byte), `top` absent or the example's top, and
 * frontend absent or 'auto' (fixtures follow the 'auto' policy). Anything else needs a real run.
 */
export function matchExample(
  examples: readonly Example[],
  source: string,
  top?: string,
  opts?: FlowOptions,
): Example | undefined {
  if ((opts?.frontend ?? 'auto') !== 'auto') return undefined
  const ex = examples.find((e) => e.source === source)
  if (!ex || (top !== undefined && top !== ex.name)) return undefined
  return ex
}

/**
 * Results for an example, shaped like the engine's ok results with `precomputed: true`.
 * Returns fresh copies: callers may mutate them (the fixtures stay untouched).
 */
export function precomputedResults(ex: Example): PrecomputedResults {
  const copy = <T>(v: T): T => structuredClone(v)
  const m = ex.meta
  return {
    synth: {
      ok: true,
      netlist: copy(ex.fixture),
      top: ex.name,
      hierarchy: copy(ex.hierarchy),
      log: PRECOMPUTED_LOG,
      precomputed: true,
      frontend: m.synth.frontend,
      warnings: copy(m.synth.warnings),
    },
    pnr: {
      ok: true,
      design: copy(ex.placed),
      log: PRECOMPUTED_LOG,
      precomputed: true,
      frontend: m.pnr.frontend,
      warnings: copy(m.pnr.warnings),
    },
    analysis: {
      ok: true,
      analysis: copy(ex.analysis),
      log: PRECOMPUTED_LOG,
      precomputed: true,
      frontend: m.analysis.frontend,
      warnings: copy(m.analysis.warnings),
    },
  }
}
