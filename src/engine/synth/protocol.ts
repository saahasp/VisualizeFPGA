// Messages between the main thread (src/engine/synth/client.ts) and worker.ts.
import type { PnrResult, SynthResult } from '../../shared/types.ts'

export type ToolName = 'yosys' | 'nextpnr'

export interface WorkerRequest {
  id: number
  /** 'synth' => synthCore (gate-level), 'pnr' => pnrCore (iCE40 place & route). */
  kind: 'synth' | 'pnr'
  source: string
  top?: string
}

export type WorkerResponse =
  | { type: 'result'; id: number; result: SynthResult | PnrResult }
  | { type: 'error'; id: number; message: string }
  /** First-run download progress of one tool, in real bytes. */
  | { type: 'progress'; tool: ToolName; done: number; total: number }
