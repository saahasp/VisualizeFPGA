// The ONE place the UI gets its engine from.
import * as synthEngine from '../../engine/synth/index.ts'
import type { EngineTool, PreloadFn } from '../../shared/types.ts'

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
