// The ONE place the UI gets its engine from.

export { synthesize, setSynthProgress } from '../../engine/synth/index.ts'
export { createSimulator, createIce40Simulator } from '../../engine/sim/index.ts'
export { placeAndRoute, setPnrProgress } from '../../engine/pnr/index.ts'
export { analyzeDesign } from '../../engine/analysis/index.ts'
export { createSampleStore, createTraceRecorder } from '../../engine/trace/index.ts'

// Phase 7: background download + compile of the WASM tools.
export { preload } from '../../engine/synth/index.ts'
/** Kept for callers written before integration; the engine always provides preload now. */
export const hasPreload = true

// Phase 9: the engine's testbench parser and runner.
export { parseTestbench, runTestbench, startTestbench } from '../../engine/testbench/index.ts'
/** Kept for callers written before integration; the engine always provides the runner now. */
export const hasTestbenchRunner = true

// Phase 10: logic depth of the gate-level design.
export { analyzeGateDepth } from '../../engine/timing/index.ts'
