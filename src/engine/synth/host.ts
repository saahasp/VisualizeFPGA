// Phase 7: the engine worker's request handling, without worker APIs (worker.ts wires it up; tests use fakes).
// - Real runs (synth/analysis/pnr) go through one queue: the WASM tools are single-instance.
// - Preloads bypass the queue. Every tool is loaded through one shared promise (createLoader), so a run
//   issued during a preload joins that download instead of starting a second one, and waits for nothing
//   else (e.g. not for a nextpnr preload when it only needs Yosys).
import type { AnalysisResult, PnrResult, SynthResult } from '../../shared/types.ts'
import { createLoader } from './loader.ts'
import type { RunRequest, ToolName, WorkerRequest, WorkerResponse } from './protocol.ts'

export interface HostDeps {
  /** Download (or read from cache) and compile `tool`. Rejects on failure. */
  load: (tool: ToolName) => Promise<unknown>
  /**
   * Run a request (Yosys is already loaded, or failed to and the run retries it). `ensure` loads a tool through the shared loader (resolves false on failure, in which
   * case the run should just go ahead: the tool then retries its own download and reports the error).
   */
  run: (
    req: RunRequest,
    ensure: (tool: ToolName) => Promise<boolean>,
  ) => Promise<SynthResult | PnrResult | AnalysisResult>
  post: (msg: WorkerResponse) => void
}

/** Returns the message handler. */
export function createEngineHost({ load, run, post }: HostDeps): (req: WorkerRequest) => void {
  const loader = createLoader(load)
  const ensure = (tool: ToolName) => loader.ensure(tool)
  let queue: Promise<void> = Promise.resolve()
  return (req) => {
    if (req.kind === 'preload') {
      void ensure(req.tool).then((ok) => post({ type: 'preloaded', id: req.id, ok }))
      return
    }
    queue = queue.then(async () => {
      try {
        // Every flow starts with Yosys: join a preload in flight (on failure, the run retries the download).
        await ensure('yosys')
        post({ type: 'result', id: req.id, result: await run(req, ensure) })
      } catch (e) {
        post({ type: 'error', id: req.id, message: e instanceof Error ? e.message : String(e) })
      }
    })
  }
}
