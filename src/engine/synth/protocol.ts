// Messages between src/engine/synth/index.ts (main thread) and worker.ts.
import type { SynthResult } from '../../shared/types.ts'

export interface SynthRequest {
  id: number
  source: string
  top?: string
}

export type SynthResponse =
  | { type: 'result'; id: number; result: SynthResult }
  | { type: 'error'; id: number; message: string }
  | { type: 'progress'; done: number; total: number }
