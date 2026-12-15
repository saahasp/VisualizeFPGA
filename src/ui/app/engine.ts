// The ONE place the UI gets its engine from. Integration = swap these two lines for:
//   export { synthesize } from '../../engine/synth/index.ts'
//   export { createSimulator } from '../../engine/sim/index.ts'
// (and delete ./mock/).
export { mockSynthesize as synthesize } from './mock/index.ts'
export { createMockSimulator as createSimulator } from './mock/index.ts'
