// Web Worker: runs synthCore off the main thread. One request at a time (Yosys is single-instance).
import './cachedFetch.ts' // must run before @yowasp/yosys loads
import type { SynthRequest, SynthResponse } from './protocol.ts'
import { synthCore } from './synthCore.ts'

const ctx = self as unknown as {
  postMessage(msg: SynthResponse): void
  onmessage: ((ev: MessageEvent<SynthRequest>) => void) | null
}

let queue: Promise<void> = Promise.resolve()

ctx.onmessage = (ev) => {
  const { id, source, top } = ev.data
  queue = queue.then(async () => {
    try {
      const result = await synthCore(source, top, {
        onProgress: (done, total) => ctx.postMessage({ type: 'progress', done, total }),
      })
      ctx.postMessage({ type: 'result', id, result })
    } catch (e) {
      ctx.postMessage({ type: 'error', id, message: e instanceof Error ? e.message : String(e) })
    }
  })
}
