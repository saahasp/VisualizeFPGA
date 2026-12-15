// Main-thread client for the engine worker (one worker, reused by synthesize and placeAndRoute).
import type {
  AnalysisResult,
  EngineTool,
  FlowOptions,
  PnrResult,
  SynthProgress,
  SynthResult,
} from '../../shared/types.ts'
import { createLoader } from './loader.ts'
import type { RunRequest, ToolName, WorkerRequest, WorkerResponse } from './protocol.ts'

interface Pending {
  resolve: (r: SynthResult | PnrResult | AnalysisResult | boolean) => void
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

/** A request without its id (distributes over the union). */
type NoId<T> = T extends unknown ? Omit<T, 'id'> : never

function post(req: NoId<WorkerRequest>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject })
    getWorker().postMessage({ ...req, id } as WorkerRequest)
  })
}

/** One shared promise per tool on this side too, so repeated preload() calls post one message. */
const preloads = createLoader<EngineTool>(async (tool) => {
  if (!(await post({ kind: 'preload', tool }))) throw new Error(`preload ${tool} failed`)
})

/** PreloadFn: download + compile `tool` in the worker. Never rejects. */
export function preloadTool(tool: EngineTool): Promise<boolean> {
  return preloads.ensure(tool)
}

function failAll(err: Error): void {
  for (const p of pending.values()) p.reject(err)
  pending.clear()
  worker?.terminate()
  worker = undefined // next call starts a fresh worker
  preloads.reset() // ...which has loaded nothing yet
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
    else if (msg.type === 'preloaded') p.resolve(msg.ok)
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
  kind: RunRequest['kind'],
  source: string,
  top?: string,
  opts?: FlowOptions,
): Promise<SynthResult | PnrResult | AnalysisResult> {
  const req: Omit<RunRequest, 'id'> = { kind, source }
  if (top !== undefined) req.top = top
  if (opts !== undefined) req.opts = { ...opts } // plain object for structured clone
  return post(req) as Promise<SynthResult | PnrResult | AnalysisResult>
}
