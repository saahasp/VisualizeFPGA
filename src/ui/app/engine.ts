// The ONE place the UI gets its engine from.
export { synthesize, setSynthProgress } from '../../engine/synth/index.ts'
export { createSimulator } from '../../engine/sim/index.ts'

// Phase 3a (iCE40) — MOCKS until src/engine/pnr and createIce40Simulator land. Integration = replace the
// two lines below with:
//   export { placeAndRoute, setPnrProgress } from '../../engine/pnr/index.ts'
//   export { createIce40Simulator } from '../../engine/sim/index.ts'
// (and delete ./mock/).
export { mockPlaceAndRoute as placeAndRoute, setMockPnrProgress as setPnrProgress } from './mock/mockIce40.ts'
export { createMockIce40Simulator as createIce40Simulator } from './mock/mockIce40.ts'
