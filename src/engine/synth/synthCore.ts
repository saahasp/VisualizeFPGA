// Pure synthesis core: runs Yosys (WASM) and turns its output into a SynthResult.
// No DOM/worker APIs, so it runs both in Node (tests) and inside the Web Worker.
import { runYosys } from '@yowasp/yosys'
import type { SynthError, SynthProgress, SynthResult, YosysNetlist } from '../../shared/types.ts'
import { buildYosysScript, isAllowedCell, YOSYS_INPUT_FILE, YOSYS_OUTPUT_FILE } from '../../shared/yosys.ts'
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

export interface SynthCoreOptions {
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
 * Synthesize `source` with the canonical Yosys script. Never throws for user errors (syntax errors,
 * unsupported constructs, disallowed cells): those return ok:false. Throws only if Yosys fails to load.
 */
export async function synthCore(
  source: string,
  top?: string,
  opts: SynthCoreOptions = {},
): Promise<SynthResult> {
  const run = await runTool({
    name: 'Yosys',
    run: runYosys,
    args: ['-q', '-l', YOSYS_LOG_FILE, '-p', buildYosysScript(top)],
    files: { [YOSYS_INPUT_FILE]: source },
    logFile: YOSYS_LOG_FILE,
    onProgress: opts.onProgress,
  })
  if (!run.ok) return run
  const { files: out, log } = run
  const json = out[YOSYS_OUTPUT_FILE]
  if (typeof json !== 'string') {
    return { ok: false, errors: [{ message: `Yosys produced no ${YOSYS_OUTPUT_FILE}` }], log }
  }
  const netlist = JSON.parse(json) as YosysNetlist
  const topName = findTop(netlist, top)
  if (topName === undefined) {
    const msg = top ? `Top module "${top}" not found in netlist` : 'Could not determine the top module'
    return { ok: false, errors: [{ message: msg }], log }
  }
  const cellErrors = checkCells(netlist)
  if (cellErrors.length > 0) return { ok: false, errors: cellErrors, log }
  return { ok: true, netlist, top: topName, log }
}
