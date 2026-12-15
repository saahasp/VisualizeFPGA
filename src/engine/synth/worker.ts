// Web Worker: runs synthCore / analysisCore / pnrCore off the main thread, one request at a time (the tools are
// single-instance). Yosys is loaded once and shared by all flows.
import './cachedFetch.ts' // must run before @yowasp/yosys loads
import { realProgress } from '../pnr/slimChipdb.ts' // must run before @yowasp/nextpnr-ice40 loads
import type { ToolName, WorkerRequest, WorkerResponse } from './protocol.ts'
import { analysisCore } from '../analysis/analysisCore.ts'
import { synthCore } from './synthCore.ts'

const ctx = self as unknown as {
  postMessage(msg: WorkerResponse): void
  onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null
}

const progress = (tool: ToolName) => (done: number, total: number) =>
  ctx.postMessage({ type: 'progress', tool, done, total })

let lastNextpnr: [number, number] | undefined
const nextpnrProgress = (done: number, total: number) => {
  lastNextpnr = realProgress(done, total)
  progress('nextpnr')(...lastNextpnr)
}

let queue: Promise<void> = Promise.resolve()

async function handle({ kind, source, top, opts }: WorkerRequest) {
  if (kind === 'synth') return synthCore(source, top, { ...opts, onProgress: progress('yosys') })
  if (kind === 'analysis') return analysisCore(source, top, opts)
  // nextpnr (1.6 MB of JS) is only loaded when the physical view is first used.
  const { pnrCore } = await import('../pnr/pnrCore.ts')
  const result = await pnrCore(source, top, {
    ...opts,
    onYosysProgress: progress('yosys'),
    onNextpnrProgress: nextpnrProgress,
  })
  // The download finished: make sure listeners see 100% even if the size estimate was off.
  if (lastNextpnr && lastNextpnr[0] < lastNextpnr[1]) progress('nextpnr')(lastNextpnr[0], lastNextpnr[0])
  lastNextpnr = undefined
  return result
}

ctx.onmessage = (ev) => {
  const req = ev.data
  queue = queue.then(async () => {
    try {
      ctx.postMessage({ type: 'result', id: req.id, result: await handle(req) })
    } catch (e) {
      ctx.postMessage({ type: 'error', id: req.id, message: e instanceof Error ? e.message : String(e) })
    }
  })
}
