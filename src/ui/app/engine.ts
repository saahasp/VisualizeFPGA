// The ONE place the UI gets its engine from.
export { synthesize, setSynthProgress } from '../../engine/synth/index.ts'
export { createSimulator, createIce40Simulator } from '../../engine/sim/index.ts'
export { placeAndRoute, setPnrProgress } from '../../engine/pnr/index.ts'

// Phase 4 — MOCKS until Engineer A lands src/engine/analysis and src/engine/trace. Integration is replacing
// this line with:
//   export { analyzeDesign } from '../../engine/analysis/index.ts'
//   export { createTraceRecorder } from '../../engine/trace/index.ts'
// and deleting src/ui/app/mock/.
export {
  mockAnalyzeDesign as analyzeDesign,
  createMockTraceRecorder as createTraceRecorder,
} from './mock/mockTrace.ts'
