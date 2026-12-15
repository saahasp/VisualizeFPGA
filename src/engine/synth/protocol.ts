// Messages between the main thread (src/engine/synth/client.ts) and worker.ts.
import type { AnalysisResult, EngineTool, FlowOptions, PnrResult, SynthResult } from '../../shared/types.ts'

export type ToolName = EngineTool

/** A real run of the user's design. */
export interface RunRequest {
  id: number
  /** 'synth' => synthCore (gate-level), 'pnr' => pnrCore (iCE40 place & route), 'analysis' => analysisCore. */
  kind: 'synth' | 'pnr' | 'analysis'
  source: string
  top?: string
  /** Frontend choice (SPEC Phase 5); omitted = 'auto'. */
  opts?: FlowOptions
}

/** Phase 7: download + compile a tool without running a design. */
export interface PreloadRequest {
  id: number
  kind: 'preload'
  tool: ToolName
}

export type WorkerRequest = RunRequest | PreloadRequest

export type WorkerResponse =
  | { type: 'result'; id: number; result: SynthResult | PnrResult | AnalysisResult }
  | { type: 'error'; id: number; message: string }
  | { type: 'preloaded'; id: number; ok: boolean }
  /** First-run download progress of one tool, in real bytes. */
  | { type: 'progress'; tool: ToolName; done: number; total: number }
