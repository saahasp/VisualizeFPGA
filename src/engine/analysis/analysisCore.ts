// Pure FSM-D analysis core: Yosys word-level flow (buildAnalysisScript) -> $fsm cells -> parseFsms.
// No DOM/worker APIs, so it runs both in Node (tests) and inside the Web Worker.
import { runYosys } from '@yowasp/yosys'
import { ANALYSIS_FILE, buildAnalysisScript, parseFsms } from '../../shared/fsm.ts'
import type { AnalysisResult, FlowOptions, YosysNetlist } from '../../shared/types.ts'
import { sortPortsBySource, type SvFrontend, YOSYS_INPUT_FILE } from '../../shared/yosys.ts'
import { classifyErrors } from '../synth/classify.ts'
import { type Attempt, frontendOrder, withFrontends } from '../synth/frontend.ts'
import { runTool } from '../synth/runTool.ts'
import { findTop, YOSYS_LOG_FILE } from '../synth/synthCore.ts'

/** Metadata-only cells (pre-flatten hierarchy); not part of the datapath. */
const IGNORED_CELLS = new Set(['$scopeinfo'])

/**
 * Find the design's state machines (controller) and its word-level datapath, following the frontend
 * policy (`opts.frontend`, default 'auto' = read_verilog then slang: read_verilog keeps enum state
 * names). Never throws for user errors (syntax errors etc.): those return ok:false. Throws only if Yosys
 * fails to load.
 */
export async function analysisCore(
  source: string,
  top?: string,
  opts?: FlowOptions,
): Promise<AnalysisResult> {
  const result = await withFrontends<AnalysisResult>(frontendOrder('analysis', opts), (frontend) =>
    analyzeOnce(source, top, frontend),
  )
  // Lead fix: in 'auto', read_verilog goes first only to keep enum state names. When it can't read
  // SystemVerilog and slang succeeds, that failure is expected, not the user's problem, so it is not
  // shown as a warning (the log still has it). Gates/iCE40 keep their warnings: there slang itself failed.
  if (result.ok && (opts?.frontend ?? 'auto') === 'auto') return { ...result, warnings: [] }
  return result.ok ? result : { ...result, errors: classifyErrors(result.errors, 'yosys', result.log) }
}

async function analyzeOnce(
  source: string,
  top: string | undefined,
  frontend: SvFrontend,
): Promise<Attempt<AnalysisResult>> {
  const run = await runTool({
    name: 'Yosys',
    run: runYosys,
    args: ['-q', '-l', YOSYS_LOG_FILE, '-p', buildAnalysisScript(top, frontend)],
    files: { [YOSYS_INPUT_FILE]: source },
    logFile: YOSYS_LOG_FILE,
  })
  if (!run.ok) return { result: run, retry: true }
  const { files, log } = run
  const fail = (message: string): Attempt<AnalysisResult> => ({
    result: { ok: false, errors: [{ message }], log },
    retry: false,
  })
  const json = files[ANALYSIS_FILE]
  if (typeof json !== 'string') return fail(`Yosys produced no ${ANALYSIS_FILE}`)
  const netlist = JSON.parse(json) as YosysNetlist<string>
  const topName = findTop(netlist, top)
  if (topName === undefined)
    return fail(top ? `Top module "${top}" not found` : 'Could not determine the top module')
  for (const mod of Object.values(netlist.modules)) {
    sortPortsBySource(mod)
    for (const [name, cell] of Object.entries(mod.cells))
      if (IGNORED_CELLS.has(cell.type)) delete mod.cells[name]
  }
  try {
    const analysis = { top: topName, netlist, fsms: parseFsms(netlist, topName) }
    return { result: { ok: true, analysis, log }, retry: false }
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e))
  }
}
