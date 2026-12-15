// Main-thread client for the engine worker (one worker, reused by synthesize and placeAndRoute).
import type {
  AnalysisResult,
  FlowOptions,
  PnrResult,
  SynthProgress,
  SynthResult,
} from '../../shared/types.ts'
import type { ToolName, WorkerRequest, WorkerResponse } from './protocol.ts'

interface Pending {
  resolve: (r: SynthResult | PnrResult | AnalysisResult) => void
  reject: (e: Error) => void
}

let worker: Worker | undefined
let nextId = 1
const pending = new Map<number, Pending>()
const progressCb: Partial<Record<ToolName, SynthProgress>> = {}

/** Receive first-run download progress of one tool. Pass undefined to unsubscribe. */
export function setToolProgress(tool: ToolName, cb: SynthProgress | undefined): void {
  progressCb[tool] = cb
}

function failAll(err: Error): void {
  for (const p of pending.values()) p.reject(err)
  pending.clear()
  worker?.terminate()
  worker = undefined // next call starts a fresh worker
}

function getWorker(): Worker {
  if (worker) return worker
  const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  w.onmessage = (ev: MessageEvent<WorkerResponse>) => {
    const msg = ev.data
    if (msg.type === 'progress') {
      progressCb[msg.tool]?.(msg.done, msg.total)
      return
    }
    const p = pending.get(msg.id)
    if (!p) return
    pending.delete(msg.id)
    if (msg.type === 'result') p.resolve(msg.result)
    else p.reject(new Error(msg.message))
  }
  w.onerror = (ev) => {
    ev.preventDefault()
    failAll(new Error(`Engine worker failed: ${ev.message || 'failed to load'}`))
  }
  worker = w
  return w
}

export function request(kind: 'synth', source: string, top?: string, opts?: FlowOptions): Promise<SynthResult>
export function request(kind: 'pnr', source: string, top?: string, opts?: FlowOptions): Promise<PnrResult>
export function request(
  kind: 'analysis',
  source: string,
  top?: string,
  opts?: FlowOptions,
): Promise<AnalysisResult>
export function request(
  kind: WorkerRequest['kind'],
  source: string,
  top?: string,
  opts?: FlowOptions,
): Promise<SynthResult | PnrResult | AnalysisResult> {
  return new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject })
    const req: WorkerRequest = { id, kind, source }
    if (top !== undefined) req.top = top
    if (opts !== undefined) req.opts = { ...opts } // plain object for structured clone
    getWorker().postMessage(req)
  })
}
