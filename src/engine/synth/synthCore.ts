// Pure synthesis core: runs Yosys (WASM) and turns its output into a SynthResult.
// No DOM/worker APIs, so it runs both in Node (tests) and inside the Web Worker.
import { runYosys } from '@yowasp/yosys'
import type { FlowOptions, SynthError, SynthProgress, SynthResult, YosysNetlist } from '../../shared/types.ts'
import {
  buildYosysScript,
  isAllowedCell,
  sortPortsBySource,
  type SvFrontend,
  YOSYS_INPUT_FILE,
  YOSYS_OUTPUT_FILE,
} from '../../shared/yosys.ts'
import { type Attempt, frontendOrder, withFrontends } from './frontend.ts'
import { runTool } from './runTool.ts'

export { parseErrors, stripAnsi } from './runTool.ts'

/**
 * Yosys writes its full log here (in its virtual filesystem). Always run Yosys with `-q -l <file>`:
 * without -q, ABC's console output crashes the WASM build (WebAssembly.Exception) on any design
 * with logic. Errors still go to stderr.
 */
export const YOSYS_LOG_FILE = 'yosys.log'

/**
 * Metadata-only cells Yosys may leave behind (`$scopeinfo` records the pre-flatten hierarchy).
 * They have no connections and no logic, so they are dropped from the netlist.
 */
const IGNORED_CELLS = new Set(['$scopeinfo'])

export interface SynthCoreOptions extends FlowOptions {
  onProgress?: SynthProgress
}

function isTrue(attr: string | undefined): boolean {
  return attr !== undefined && /1/.test(attr)
}

/** Pick the top module: the requested one, else the one with attribute `top`, else the only one. */
export function findTop(
  netlist: { modules: Record<string, { attributes?: Record<string, string> }> },
  top?: string,
): string | undefined {
  if (top !== undefined) return top in netlist.modules ? top : undefined
  const names = Object.keys(netlist.modules)
  return (
    names.find((n) => isTrue(netlist.modules[n].attributes?.top)) ??
    (names.length === 1 ? names[0] : undefined)
  )
}

/** Drop metadata cells and report any cell outside ALLOWED_CELLS. */
function checkCells(netlist: YosysNetlist): SynthError[] {
  const errors: SynthError[] = []
  for (const [modName, mod] of Object.entries(netlist.modules)) {
    for (const [cellName, cell] of Object.entries(mod.cells)) {
      const type = cell.type as string
      if (IGNORED_CELLS.has(type)) {
        delete mod.cells[cellName]
      } else if (!isAllowedCell(type)) {
        errors.push({
          message:
            `Unsupported cell type ${type} (cell "${cellName}" in module ${modName}). ` +
            'Only simple gates and positive-edge flip-flops are supported (no latches or memories).',
        })
      }
    }
  }
  return errors
}

/**
 * Synthesize `source` with the canonical Yosys script, following the frontend policy (`opts.frontend`,
 * default 'auto' = slang then read_verilog). Never throws for user errors (syntax errors, unsupported
 * constructs, disallowed cells): those return ok:false. Throws only if Yosys fails to load.
 */
export async function synthCore(
  source: string,
  top?: string,
  opts: SynthCoreOptions = {},
): Promise<SynthResult> {
  return withFrontends<SynthResult>(frontendOrder('gates', opts), (frontend) =>
    synthOnce(source, top, frontend, opts.onProgress),
  )
}

async function synthOnce(
  source: string,
  top: string | undefined,
  frontend: SvFrontend,
  onProgress?: SynthProgress,
): Promise<Attempt<SynthResult>> {
  const run = await runTool({
    name: 'Yosys',
    run: runYosys,
    args: ['-q', '-l', YOSYS_LOG_FILE, '-p', buildYosysScript(top, frontend)],
    files: { [YOSYS_INPUT_FILE]: source },
    logFile: YOSYS_LOG_FILE,
    onProgress,
  })
  if (!run.ok) return { result: run, retry: true }
  const fail = (message: string): Attempt<SynthResult> => ({
    result: { ok: false, errors: [{ message }], log: run.log },
    retry: false,
  })
  const json = run.files[YOSYS_OUTPUT_FILE]
  if (typeof json !== 'string') return fail(`Yosys produced no ${YOSYS_OUTPUT_FILE}`)
  const netlist = JSON.parse(json) as YosysNetlist
  const topName = findTop(netlist, top)
  if (topName === undefined) {
    return fail(top ? `Top module "${top}" not found in netlist` : 'Could not determine the top module')
  }
  const cellErrors = checkCells(netlist)
  if (cellErrors.length > 0) return { result: { ok: false, errors: cellErrors, log: run.log }, retry: false }
  for (const mod of Object.values(netlist.modules)) sortPortsBySource(mod)
  return { result: { ok: true, netlist, top: topName, log: run.log }, retry: false }
}
