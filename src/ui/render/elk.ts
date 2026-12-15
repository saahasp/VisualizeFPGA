// ELK (≈470 KB gzipped) is loaded on first use, not with the app, so precomputed example layouts can
// paint the first circuit before it arrives (Phase 7).
// Phase 8: in the browser ELK runs in a Web Worker (elk-worker.min.js through elkjs' `workerFactory`), so
// laying out a big design never blocks the page. Each `ElkRunner` owns one worker; `cancel()` terminates it
// (ELK can't be interrupted otherwise) and rejects the pending layouts, and the next layout starts a fresh
// worker. Without Worker (Node / Vitest) the bundled, same-thread ELK is used instead.
import type { ELK, ElkNode } from 'elkjs/lib/elk-api.js'
import workerUrl from 'elkjs/lib/elk-worker.min.js?url'

/** A layout was cancelled (a newer one replaced it, or its view went away). */
export class LayoutCancelled extends Error {
  constructor() {
    super('Layout cancelled')
    this.name = 'LayoutCancelled'
  }
}

const hasWorker = typeof Worker !== 'undefined'

async function createElk(): Promise<ELK> {
  // `!import.meta.env.PROD` lets the production build drop the 1.5 MB same-thread bundle entirely.
  if (!import.meta.env.PROD && !hasWorker) {
    const m = await import('elkjs/lib/elk.bundled.js')
    return new m.default()
  }
  const m = await import('elkjs/lib/elk-api.js')
  // Classic worker: elk-worker.min.js is a plain script that installs `self.onmessage`.
  return new m.default({ workerFactory: () => new Worker(workerUrl, { name: 'elk' }) })
}

export class ElkRunner {
  private elk?: Promise<ELK>
  private pending = new Set<(e: Error) => void>()

  /** Lay out `graph`; rejects with LayoutCancelled if `cancel()` is called first. */
  layout(graph: ElkNode): Promise<ElkNode> {
    if (!this.elk) {
      const p = createElk()
      this.elk = p
      p.catch(() => this.elk === p && (this.elk = undefined))
    }
    const elkP = this.elk
    return new Promise<ElkNode>((resolve, reject) => {
      const fail = (e: Error) => {
        this.pending.delete(fail)
        reject(e)
      }
      this.pending.add(fail)
      elkP
        .then((elk) => elk.layout(graph))
        .then(
          (out) => {
            if (!this.pending.delete(fail)) return
            resolve(out)
          },
          (e: unknown) => fail(e instanceof Error ? e : new Error(String(e))),
        )
    })
  }

  /** True while a layout is running. */
  get busy(): boolean {
    return this.pending.size > 0
  }

  /** Stop every running layout (terminates the worker; the next layout starts a new one). */
  cancel(): void {
    if (!this.pending.size) return
    const fails = [...this.pending]
    this.pending.clear()
    const elkP = this.elk
    this.elk = undefined
    if (hasWorker)
      void elkP?.then(
        (elk) => elk.terminateWorker(),
        () => {},
      )
    for (const f of fails) f(new LayoutCancelled())
  }
}

const shared = new ElkRunner()

/** Lay out on the shared worker (FSM-D views): small graphs, never cancelled. */
export const sharedLayout = (graph: ElkNode): Promise<ElkNode> => shared.layout(graph)
