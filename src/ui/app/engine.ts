// The ONE place the UI gets its engine from.
import * as synthEngine from '../../engine/synth/index.ts'
import type { EngineTool, ParseTestbenchFn, PreloadFn, RunTestbenchFn } from '../../shared/types.ts'

export { synthesize, setSynthProgress } from '../../engine/synth/index.ts'
export { createSimulator, createIce40Simulator } from '../../engine/sim/index.ts'
export { placeAndRoute, setPnrProgress } from '../../engine/pnr/index.ts'
export { analyzeDesign } from '../../engine/analysis/index.ts'
export { createTraceRecorder } from '../../engine/trace/index.ts'

// Phase 7: the engine's `preload` (src/engine/synth/index.ts). Until it exists, a no-op that resolves true;
// `hasPreload` lets the status indicator avoid claiming a tool is ready when nothing was loaded.
const enginePreload = Reflect.get(synthEngine, 'preload') as PreloadFn | undefined
export const hasPreload = typeof enginePreload === 'function'
export const preload: PreloadFn = (tool: EngineTool) =>
  hasPreload ? enginePreload!(tool).catch(() => false) : Promise.resolve(true)

// Phase 9: the engine's testbench runner (src/engine/testbench/index.ts, Engineer A). Picked up
// automatically once that folder exists (the glob is empty until then); until then a stub that reports
// it isn't available.
interface TestbenchEngine {
  runTestbench?: RunTestbenchFn
  parseTestbench?: ParseTestbenchFn
}
const tbEngine = Object.values(
  import.meta.glob<TestbenchEngine>('../../engine/testbench/index.ts', { eager: true }),
)[0]
const notAvailable = () => ({
  ok: false as const,
  errors: [{ line: 1, message: 'Testbench runner not available yet' }],
})
let tbImpl: Required<TestbenchEngine> | null =
  tbEngine?.runTestbench && tbEngine.parseTestbench ? (tbEngine as Required<TestbenchEngine>) : null
export let hasTestbenchRunner = tbImpl !== null
export const runTestbench: RunTestbenchFn = (...a) => (tbImpl ? tbImpl.runTestbench(...a) : notAvailable())
export const parseTestbench: ParseTestbenchFn = (...a) =>
  tbImpl ? tbImpl.parseTestbench(...a) : notAvailable()

// Dev only, until the engine's runner is merged: `?tbref` in the URL uses the UI's test reference runner
// (src/ui/app/testbenchRef.testutil.ts) so the testbench UI can be tried. Not in production builds.
if (import.meta.env.DEV && !tbImpl && typeof location !== 'undefined' && /[?&]tbref\b/.test(location.search))
  void import('./testbenchRef.testutil.ts').then((m) => {
    tbImpl = { runTestbench: m.runTestbenchRef, parseTestbench: m.parseTestbenchRef }
    hasTestbenchRunner = true
    console.info('Testbench: using the UI reference runner (?tbref, dev only)')
  })
