// The engine's WASM tools: download progress, background preloading after the first paint, and the status
// rows (toolchain.ts).
import { useCallback, useEffect, useRef, useState } from 'react'
import type { EngineTool } from '../../shared/types.ts'
import { hasPreload, preload, setPnrProgress, setSynthProgress } from './engine.ts'
import { downloadPct, toolStatusRows, type Tools, type ToolStatusRow } from './toolchain.ts'

/** Run `fn` when the browser is idle (after the first paint). */
function whenIdle(fn: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const h = requestIdleCallback(fn, { timeout: 3000 })
    return () => cancelIdleCallback(h)
  }
  const t = setTimeout(fn, 300)
  return () => clearTimeout(t)
}

export interface ToolchainApi {
  tools: Tools
  rows: ToolStatusRow[]
  /** First-time Yosys download progress, 0–99; null when not downloading. */
  synthDownloadPct: number | null
  /** First-time nextpnr + chip database download progress; null when not downloading. */
  pnrDownloadPct: number | null
  markReady: (t: EngineTool) => void
  /** Preload a tool once in the background; resolves to whether it is ready. */
  warmUp: (t: EngineTool) => Promise<boolean>
}

export function useToolchain(): ToolchainApi {
  const [tools, setTools] = useState<Tools>({ yosys: { state: 'idle' }, nextpnr: { state: 'idle' } })
  const [synthDownloadPct, setSynthDownloadPct] = useState<number | null>(null)
  const [pnrDownloadPct, setPnrDownloadPct] = useState<number | null>(null)

  const markReady = useCallback(
    (t: EngineTool) => setTools((s) => (s[t].state === 'ready' ? s : { ...s, [t]: { state: 'ready' } })),
    [],
  )

  // Download progress from the engine (real runs and preloads report to the same callbacks): the one-time
  // ~18 MB Yosys download and the nextpnr chip database (cached by the browser afterwards).
  useEffect(() => {
    const track = (t: EngineTool, setPct: (p: number | null) => void) => {
      let last = -1
      return (done: number, total: number) => {
        const pct = downloadPct(done, total)
        if (pct === last) return
        last = pct
        setPct(pct >= 100 ? null : pct)
        setTools((s) => (s[t].state === 'ready' ? s : { ...s, [t]: { state: 'downloading', pct } }))
      }
    }
    setSynthProgress(track('yosys', setSynthDownloadPct))
    setPnrProgress(track('nextpnr', setPnrDownloadPct))
    return () => {
      setSynthProgress(undefined)
      setPnrProgress(undefined)
    }
  }, [])

  const preloaded = useRef(new Set<EngineTool>())
  const warmUp = useCallback(
    async (t: EngineTool): Promise<boolean> => {
      if (preloaded.current.has(t)) return true
      preloaded.current.add(t)
      if (hasPreload)
        setTools((s) => (s[t].state === 'idle' ? { ...s, [t]: { state: 'downloading', pct: 0 } } : s))
      const ok = await preload(t)
      if (!hasPreload) return ok
      if (ok) markReady(t)
      else {
        preloaded.current.delete(t) // the next real run (or visit to the view) retries
        setTools((s) => (s[t].state === 'ready' ? s : { ...s, [t]: { state: 'failed' } }))
      }
      return ok
    },
    [markReady],
  )

  // After the first paint: warm up Yosys, then (when idle again) nextpnr.
  useEffect(() => {
    let cancelNext = () => {}
    const cancel = whenIdle(() => {
      void warmUp('yosys').then((ok) => {
        if (ok) cancelNext = whenIdle(() => void warmUp('nextpnr'))
      })
    })
    return () => {
      cancel()
      cancelNext()
    }
  }, [warmUp])

  return { tools, rows: toolStatusRows(tools), synthDownloadPct, pnrDownloadPct, markReady, warmUp }
}
