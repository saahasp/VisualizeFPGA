// Pure FSM-D analysis core: Yosys word-level flow (buildAnalysisScript) -> $fsm cells -> parseFsms.
// No DOM/worker APIs, so it runs both in Node (tests) and inside the Web Worker.
import { runYosys } from '@yowasp/yosys'
import { ANALYSIS_FILE, buildAnalysisScript, parseFsms } from '../../shared/fsm.ts'
import type { AnalysisResult, YosysNetlist } from '../../shared/types.ts'
import { YOSYS_INPUT_FILE } from '../../shared/yosys.ts'
import { runTool } from '../synth/runTool.ts'
import { findTop, YOSYS_LOG_FILE } from '../synth/synthCore.ts'

/** Metadata-only cells (pre-flatten hierarchy); not part of the datapath. */
const IGNORED_CELLS = new Set(['$scopeinfo'])

/**
 * Find the design's state machines (controller) and its word-level datapath. Never throws for user
 * errors (syntax errors etc.): those return ok:false. Throws only if Yosys fails to load.
 */
export async function analysisCore(source: string, top?: string): Promise<AnalysisResult> {
  const run = await runTool({
    name: 'Yosys',
    run: runYosys,
    args: ['-q', '-l', YOSYS_LOG_FILE, '-p', buildAnalysisScript(top)],
    files: { [YOSYS_INPUT_FILE]: source },
    logFile: YOSYS_LOG_FILE,
  })
  if (!run.ok) return run
  const { files, log } = run
  const json = files[ANALYSIS_FILE]
  if (typeof json !== 'string') {
    return { ok: false, errors: [{ message: `Yosys produced no ${ANALYSIS_FILE}` }], log }
  }
  const netlist = JSON.parse(json) as YosysNetlist<string>
  const topName = findTop(netlist, top)
  if (topName === undefined) {
    const msg = top ? `Top module "${top}" not found` : 'Could not determine the top module'
    return { ok: false, errors: [{ message: msg }], log }
  }
  for (const mod of Object.values(netlist.modules)) {
    for (const [name, cell] of Object.entries(mod.cells))
      if (IGNORED_CELLS.has(cell.type)) delete mod.cells[name]
  }
  try {
    return { ok: true, analysis: { top: topName, netlist, fsms: parseFsms(netlist, topName) }, log }
  } catch (e) {
    return { ok: false, errors: [{ message: e instanceof Error ? e.message : String(e) }], log }
  }
}
