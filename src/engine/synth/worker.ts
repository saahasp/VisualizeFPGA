// Web Worker: runs synthCore / analysisCore / pnrCore off the main thread, one request at a time (the tools are
// single-instance), and preloads tools on request (Phase 7). Yosys is loaded once and shared by all flows.
// Request handling lives in host.ts.
import './cachedFetch.ts' // must run before @yowasp/yosys loads
import { realProgress } from '../pnr/slimChipdb.ts' // must run before @yowasp/nextpnr-ice40 loads
import type { ToolName, WorkerRequest, WorkerResponse } from './protocol.ts'
import { analysisCore } from '../analysis/analysisCore.ts'
import { createEngineHost } from './host.ts'
import { synthCore } from './synthCore.ts'
import { loadTool } from './tools.ts'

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
/** The download finished: make sure listeners see 100% even if the size estimate was off. */
const nextpnrDone = () => {
  if (lastNextpnr && lastNextpnr[0] < lastNextpnr[1]) progress('nextpnr')(lastNextpnr[0], lastNextpnr[0])
  lastNextpnr = undefined
}

const handle = createEngineHost({
  post: (msg) => ctx.postMessage(msg),
  load: async (tool) => {
    if (tool === 'yosys') return loadTool('yosys', progress('yosys'))
    try {
      await loadTool('nextpnr', nextpnrProgress)
    } finally {
      nextpnrDone()
    }
  },
  run: async ({ kind, source, top, opts }, ensure) => {
    if (kind === 'synth') return synthCore(source, top, { ...opts, onProgress: progress('yosys') })
    if (kind === 'analysis') return analysisCore(source, top, opts)
    const { pnrCore } = await import('../pnr/pnrCore.ts')
    const result = await pnrCore(source, top, {
      ...opts,
      onYosysProgress: progress('yosys'),
      onNextpnrProgress: nextpnrProgress,
      beforeNextpnr: () => ensure('nextpnr'),
    })
    nextpnrDone()
    return result
  },
})

ctx.onmessage = (ev) => handle(ev.data)
