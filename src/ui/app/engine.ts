// The ONE place the UI gets its engine from.
export { synthesize, setSynthProgress } from '../../engine/synth/index.ts'
export { createSimulator, createIce40Simulator } from '../../engine/sim/index.ts'
export { placeAndRoute, setPnrProgress } from '../../engine/pnr/index.ts'
export { analyzeDesign } from '../../engine/analysis/index.ts'
export { createTraceRecorder } from '../../engine/trace/index.ts'
