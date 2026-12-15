// Browser entry point: synthesize() via the shared engine Web Worker.
import type { SynthesizeFn, SynthProgress } from '../../shared/types.ts'
import { request, setToolProgress } from './client.ts'

/** Receive progress of the ~85 MB first-time Yosys download. Pass undefined to unsubscribe. */
export function setSynthProgress(cb: SynthProgress | undefined): void {
  setToolProgress('yosys', cb)
}

export const synthesize: SynthesizeFn = (source, top, opts) => request('synth', source, top, opts)
