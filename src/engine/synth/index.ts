// Browser entry point: synthesize() and preload() via the shared engine Web Worker.
import type { PreloadFn, SynthesizeFn, SynthProgress } from '../../shared/types.ts'
import { preloadTool, request, setToolProgress } from './client.ts'

/**
 * Receive progress of the first-time Yosys download (~18 MB sent gzip-compressed; YoWASP counts the
 * ~85 MB unpacked, so the percentage is right either way). Pass undefined to unsubscribe.
 */
export function setSynthProgress(cb: SynthProgress | undefined): void {
  setToolProgress('yosys', cb)
}

export const synthesize: SynthesizeFn = (source, top, opts) => request('synth', source, top, opts)

/**
 * Phase 7: download (or read from Cache Storage) and compile 'yosys' or 'nextpnr' in the engine worker
 * without running a design. Progress goes to setSynthProgress / setPnrProgress. Idempotent; concurrent
 * calls share one promise; never rejects (false on failure; the next call or run retries). A run issued
 * meanwhile joins the same download.
 */
export const preload: PreloadFn = (tool) => preloadTool(tool)
