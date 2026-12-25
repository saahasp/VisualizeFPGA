// Download state of the engine's WASM tools, for the status indicator (Phase 7). Pure.
import type { EngineTool } from '../../shared/types.ts'

export type ToolStatus =
  { state: 'idle' } | { state: 'downloading'; pct: number } | { state: 'ready' } | { state: 'failed' }

export type Tools = Record<EngineTool, ToolStatus>

export const TOOL_LABEL: Record<EngineTool, string> = { yosys: 'Synthesizer', nextpnr: 'FPGA tools' }
export const TOOL_SIZE: Record<EngineTool, string> = { yosys: '~18 MB', nextpnr: '~6 MB' }
export const TOOLS_TITLE = `One-time downloads, cached afterwards: synthesizer ${TOOL_SIZE.yosys}, FPGA tools ${TOOL_SIZE.nextpnr} more.`

export interface ToolStatusRow {
  t: EngineTool
  state: ToolStatus['state']
  text: string
}

/** "Synthesizer: downloading 42%" → "ready". nextpnr only shows once Yosys is ready. */
export function toolStatusRows(tools: Tools): ToolStatusRow[] {
  return (['yosys', 'nextpnr'] as const)
    .filter((t) => tools[t].state !== 'idle' && !(t === 'nextpnr' && tools.yosys.state !== 'ready'))
    .map((t) => {
      const st = tools[t]
      const text =
        st.state === 'downloading'
          ? st.pct >= 100
            ? 'starting…'
            : `downloading ${st.pct}%`
          : st.state === 'ready'
            ? 'ready'
            : 'download failed (retries on next run)'
      return { t, state: st.state, text: `${TOOL_LABEL[t]}: ${text}` }
    })
}

/** Download percentage from bytes, 0–100. */
export const downloadPct = (done: number, total: number): number =>
  total > 0 ? Math.floor((100 * done) / total) : 0
