// Phase 7: preload logic (loader, worker host, main-thread client) with fake tools; then the real tools.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import type { SynthResult } from '../../shared/types.ts'
import { pnrCore } from '../pnr/pnrCore.ts'
import { createEngineHost } from './host.ts'
import { createLoader } from './loader.ts'
import type { RunRequest, ToolName, WorkerRequest, WorkerResponse } from './protocol.ts'
import { synthCore } from './synthCore.ts'
import { loadTool } from './tools.ts'

interface Deferred {
  promise: Promise<void>
  resolve: () => void
  reject: (e: unknown) => void
}
function deferred(): Deferred {
  let resolve!: () => void
  let reject!: (e: unknown) => void
  const promise = new Promise<void>((res, rej) => ((resolve = res), (reject = rej)))
  return { promise, resolve, reject }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

describe('createLoader', () => {
  it('loads once: sequential and concurrent calls share one promise', async () => {
    const d = deferred()
    const load = vi.fn(() => d.promise)
    const l = createLoader<string>(load)
    const [a, b] = [l.ensure('yosys'), l.ensure('yosys')]
    expect(a).toBe(b)
    d.resolve()
    expect(await Promise.all([a, b, l.ensure('yosys')])).toEqual([true, true, true])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('keys are independent', async () => {
    const load = vi.fn(async (_tool: string) => {})
    const l = createLoader<string>(load)
    await Promise.all([l.ensure('yosys'), l.ensure('nextpnr'), l.ensure('yosys')])
    expect(load.mock.calls.map((c) => c[0])).toEqual(['yosys', 'nextpnr'])
  })

  it('never rejects (async or sync failure); the next call retries', async () => {
    let n = 0
    const load = vi.fn((): Promise<void> => {
      n++
      if (n === 1) throw new Error('sync boom')
      if (n === 2) return Promise.reject(new Error('network'))
      return Promise.resolve()
    })
    const l = createLoader<string>(load)
    expect(await l.ensure('yosys')).toBe(false)
    expect(await l.ensure('yosys')).toBe(false)
    expect(await l.ensure('yosys')).toBe(true)
    expect(await l.ensure('yosys')).toBe(true)
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('reset() forgets loaded tools', async () => {
    const load = vi.fn(async () => {})
    const l = createLoader<string>(load)
    await l.ensure('yosys')
    l.reset()
    await l.ensure('yosys')
    expect(load).toHaveBeenCalledTimes(2)
  })
})

/** A worker host with controllable fake tools. */
function fakeHost() {
  const loads: Record<ToolName, Deferred[]> = { yosys: [], nextpnr: [] }
  const events: string[] = []
  const posted: WorkerResponse[] = []
  const runs: Deferred[] = []
  const handle = createEngineHost({
    load: (tool) => {
      events.push(`load ${tool}`)
      const d = deferred()
      loads[tool].push(d)
      return d.promise
    },
    run: async (req: RunRequest, ensure) => {
      events.push(`run ${req.id}`)
      if (req.kind === 'pnr') events.push(`nextpnr ${await ensure('nextpnr')}`)
      const d = deferred()
      runs.push(d)
      await d.promise
      return { ok: true, log: req.source } as unknown as SynthResult
    },
    post: (msg) => {
      posted.push(msg)
      events.push(
        msg.type === 'preloaded'
          ? `preloaded ${msg.id} ${msg.ok}`
          : `${msg.type} ${msg.type === 'progress' ? msg.tool : msg.id}`,
      )
    },
  })
  const synth = (id: number): WorkerRequest => ({ id, kind: 'synth', source: `s${id}` })
  const preload = (id: number, tool: ToolName): WorkerRequest => ({ id, kind: 'preload', tool })
  return { handle, loads, events, posted, runs, synth, preload }
}

describe('engine worker host (fake tools)', () => {
  it('a synth issued during a Yosys preload joins the same download', async () => {
    const h = fakeHost()
    h.handle(h.preload(1, 'yosys'))
    h.handle(h.preload(2, 'yosys'))
    h.handle(h.synth(3))
    await tick()
    expect(h.events).toEqual(['load yosys']) // one download; the synth waits for it
    h.loads.yosys[0].resolve()
    await tick()
    expect(h.events).toEqual(['load yosys', 'preloaded 1 true', 'preloaded 2 true', 'run 3'])
    h.runs[0].resolve()
    await tick()
    expect(h.events.at(-1)).toBe('result 3')
    h.handle(h.preload(4, 'yosys')) // already loaded: answers at once, no new load
    await tick()
    expect(h.events.at(-1)).toBe('preloaded 4 true')
    expect(h.loads.yosys).toHaveLength(1)
  })

  it('a synth does not wait for a nextpnr preload', async () => {
    const h = fakeHost()
    h.handle(h.preload(1, 'yosys'))
    h.loads.yosys[0].resolve()
    await tick()
    h.handle(h.preload(2, 'nextpnr')) // never finishes in this test
    h.handle(h.synth(3))
    await tick()
    h.runs[0].resolve()
    await tick()
    expect(h.events).toEqual(['load yosys', 'preloaded 1 true', 'load nextpnr', 'run 3', 'result 3'])
  })

  it('preloads bypass the run queue; pnr joins a nextpnr preload when it gets to nextpnr', async () => {
    const h = fakeHost()
    h.handle(h.synth(1)) // loads Yosys itself (no preload)
    await tick()
    h.loads.yosys[0].resolve()
    await tick()
    h.handle(h.preload(2, 'nextpnr')) // starts although run 1 is still busy
    h.handle({ id: 3, kind: 'pnr', source: 'p' })
    await tick()
    expect(h.events).toEqual(['load yosys', 'run 1', 'load nextpnr'])
    h.runs[0].resolve()
    await tick()
    expect(h.events.slice(3)).toEqual(['result 1', 'run 3']) // pnr waits for the same nextpnr download
    h.loads.nextpnr[0].resolve()
    await tick()
    expect(h.events.slice(5)).toEqual(['preloaded 2 true', 'nextpnr true'])
    expect(h.loads.nextpnr).toHaveLength(1)
  })

  it('a failed preload reports ok:false; the next preload or run retries', async () => {
    const h = fakeHost()
    h.handle(h.preload(1, 'yosys'))
    h.handle(h.synth(2))
    h.loads.yosys[0].reject(new Error('offline'))
    await tick()
    expect(h.events).toEqual(['load yosys', 'preloaded 1 false', 'run 2']) // the run goes ahead anyway
    h.handle(h.preload(3, 'yosys'))
    await tick()
    expect(h.loads.yosys).toHaveLength(2)
    h.loads.yosys[1].resolve()
    await tick()
    expect(h.events.at(-1)).toBe('preloaded 3 true')
  })
})

describe('client preload (fake Worker running the host with fake tools)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  async function setup(loadImpl: (tool: ToolName) => Promise<unknown>) {
    const messages: WorkerRequest[] = []
    class FakeWorker {
      onmessage: ((ev: { data: WorkerResponse }) => void) | null = null
      onerror: unknown = null
      private host = createEngineHost({
        load: loadImpl,
        run: async (req) => ({ ok: true, log: `ran ${req.source}` }) as unknown as SynthResult,
        post: (msg) => queueMicrotask(() => this.onmessage?.({ data: msg })),
      })
      postMessage(req: WorkerRequest) {
        messages.push(req)
        this.host(req)
      }
      terminate() {}
    }
    vi.stubGlobal('Worker', FakeWorker)
    const synth = await import('./index.ts')
    const pnr = await import('../pnr/index.ts')
    return { messages, synth, pnr }
  }

  it('concurrent and repeated preloads post one message; synthesize still works', async () => {
    const d = deferred()
    const load = vi.fn(() => d.promise)
    const { messages, synth, pnr } = await setup(load)
    expect(pnr.preload).toBe(synth.preload)
    const a = synth.preload('yosys')
    const b = synth.preload('yosys')
    const r = synth.synthesize('module m; endmodule')
    d.resolve()
    expect(await Promise.all([a, b])).toEqual([true, true])
    expect(await synth.preload('yosys')).toBe(true)
    expect((await r).log).toBe('ran module m; endmodule')
    expect(messages.map((m) => m.kind)).toEqual(['preload', 'synth'])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('resolves false on failure (never rejects) and retries on the next call', async () => {
    let fail = true
    const { messages, synth } = await setup(async () => {
      if (fail) throw new Error('offline')
    })
    expect(await synth.preload('nextpnr')).toBe(false)
    fail = false
    expect(await synth.preload('nextpnr')).toBe(true)
    expect(messages.filter((m) => m.kind === 'preload')).toHaveLength(2)
  })
})

describe('real tools in Node', () => {
  it('loadTool(yosys) twice, then a real synth works', async () => {
    await loadTool('yosys')
    await loadTool('yosys')
    const r = await synthCore(EXAMPLES[0].source)
    expect(r.ok).toBe(true)
  })

  it('loadTool(nextpnr), then a real place & route works', async () => {
    await loadTool('nextpnr')
    const ex = EXAMPLES.find((e) => e.name === 'full_adder')!
    let joined = false
    const r = await pnrCore(ex.source, undefined, { beforeNextpnr: async () => (joined = true) })
    expect(r.ok).toBe(true)
    expect(joined).toBe(true)
  })
})
