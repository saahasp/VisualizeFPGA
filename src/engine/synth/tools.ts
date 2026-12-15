// Phase 7: download (or read from Cache Storage) and compile a YoWASP tool without running anything.
// YoWASP's `run()` with no arguments fetches + compiles the WASM modules and resources, then returns.
// Pure (no worker APIs): runs in Node (tests) and in the worker. Note: two concurrent first runs of the same
// YoWASP tool each start their own download, so callers share one load (loader.ts / host.ts).
import { runYosys } from '@yowasp/yosys'
import type { SynthProgress } from '../../shared/types.ts'
import type { ToolName } from './protocol.ts'

type Fetching = { fetchProgress?: (e: { doneLength: number; totalLength: number }) => void }
const options = (onProgress?: SynthProgress): Fetching =>
  onProgress ? { fetchProgress: (e) => onProgress(e.doneLength, e.totalLength) } : {}

export async function loadTool(tool: ToolName, onProgress?: SynthProgress): Promise<void> {
  if (tool === 'yosys') {
    await runYosys(undefined, {}, options(onProgress))
  } else {
    // nextpnr's JS (1.6 MB) is only fetched when it is first needed.
    const { runNextpnrIce40 } = await import('@yowasp/nextpnr-ice40')
    await runNextpnrIce40(undefined, {}, options(onProgress))
  }
}
