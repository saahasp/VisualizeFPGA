// Browser entry point: synthesize() via a single reused Web Worker.
import type { SynthesizeFn, SynthProgress, SynthResult } from '../../shared/types.ts'
import type { SynthRequest, SynthResponse } from './protocol.ts'

interface Pending {
  resolve: (r: SynthResult) => void
  reject: (e: Error) => void
}

let worker: Worker | undefined
let nextId = 1
const pending = new Map<number, Pending>()
let progressCb: SynthProgress | undefined

/** Receive progress of the ~85 MB first-time Yosys download. Pass undefined to unsubscribe. */
export function setSynthProgress(cb: SynthProgress | undefined): void {
  progressCb = cb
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
  w.onmessage = (ev: MessageEvent<SynthResponse>) => {
    const msg = ev.data
    if (msg.type === 'progress') {
      progressCb?.(msg.done, msg.total)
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
    failAll(new Error(`Synthesis worker failed: ${ev.message || 'failed to load'}`))
  }
  worker = w
  return w
}

export const synthesize: SynthesizeFn = (source, top) =>
  new Promise<SynthResult>((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject })
    const req: SynthRequest = top === undefined ? { id, source } : { id, source, top }
    getWorker().postMessage(req)
  })
