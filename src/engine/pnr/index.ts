// Browser entry point: placeAndRoute() via the shared engine Web Worker (same worker and Yosys
// instance as synthesize()).
import type { PlaceAndRouteFn, SynthProgress } from '../../shared/types.ts'
import { request, setToolProgress } from '../synth/client.ts'

/**
 * Receive progress of the first-time nextpnr download (~21 MB: WASM + the slim HX1K chip database),
 * in real bytes. Yosys's own download, if placeAndRoute runs first, is reported to setSynthProgress.
 */
export function setPnrProgress(cb: SynthProgress | undefined): void {
  setToolProgress('nextpnr', cb)
}

export const placeAndRoute: PlaceAndRouteFn = (source, top, opts) => request('pnr', source, top, opts)
