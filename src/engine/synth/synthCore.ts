// Pure synthesis core: runs Yosys (WASM) and turns its output into a SynthResult.
// No DOM/worker APIs, so it runs both in Node (tests) and inside the Web Worker.
import { runYosys } from '@yowasp/yosys'
import type { FlowOptions, SynthError, SynthProgress, SynthResult, YosysNetlist } from '../../shared/types.ts'
import { buildHierarchy, SCOPEINFO_CELL, stripMetadataCells } from '../../shared/hierarchy.ts'
import {
  buildYosysScript,
  type GateMapping,
  isAllowedCell,
  sortPortsBySource,
  type SvFrontend,
  YOSYS_INPUT_FILE,
  YOSYS_OUTPUT_FILE,
} from '../../shared/yosys.ts'
import { classifyErrors, LATCH_HELP, LATCH_RE } from './classify.ts'
import { type Attempt, frontendOrder, withFrontends } from './frontend.ts'
import { runTool } from './runTool.ts'

export { parseErrors, stripAnsi } from './runTool.ts'

/**
 * Yosys writes its full log here (in its virtual filesystem). Always run Yosys with `-q -l <file>`:
 * without -q, ABC's console output crashes the WASM build (WebAssembly.Exception) on any design
 * with logic. Errors still go to stderr.
 */
export const YOSYS_LOG_FILE = 'yosys.log'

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

/** Cells outside ALLOWED_CELLS (ignoring the metadata-only `$scopeinfo` cells), as user-facing errors. */
export function disallowedCellErrors(netlist: YosysNetlist<string>): SynthError[] {
  const errors: SynthError[] = []
  for (const [modName, mod] of Object.entries(netlist.modules)) {
    for (const [cellName, cell] of Object.entries(mod.cells)) {
      if (cell.type === SCOPEINFO_CELL || isAllowedCell(cell.type)) continue
      const what = `cell type ${cell.type} (cell "${cellName}" in module ${modName})`
      errors.push({
        message: LATCH_RE.test(cell.type)
          ? `${LATCH_HELP} (Unsupported ${what}.)`
          : `Unsupported ${what}. ` +
            'Only simple gates and positive-edge flip-flops are supported (no latches or memories).',
        kind: 'unsupported-construct',
      })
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
  const r = await withFrontends<SynthResult>(frontendOrder('gates', opts), (frontend) =>
    synthOnce(source, top, frontend, opts.onProgress),
  )
  return r.ok ? r : { ...r, errors: classifyErrors(r.errors, 'yosys', r.log) }
}

/** One Yosys run with a given mapping: either a final failure, or the raw netlist (still with $scopeinfo). */
type MappedRun =
  | { done: Attempt<SynthResult> }
  | { done?: undefined; netlist: YosysNetlist<string>; top: string; log: string; bad: SynthError[] }

async function runMapping(
  source: string,
  top: string | undefined,
  frontend: SvFrontend,
  mapping: GateMapping,
  onProgress?: SynthProgress,
): Promise<MappedRun> {
  const run = await runTool({
    name: 'Yosys',
    run: runYosys,
    args: ['-q', '-l', YOSYS_LOG_FILE, '-p', buildYosysScript(top, frontend, mapping)],
    files: { [YOSYS_INPUT_FILE]: source },
    logFile: YOSYS_LOG_FILE,
    onProgress,
  })
  if (!run.ok) return { done: { result: run, retry: true } }
  const fail = (message: string): MappedRun => ({
    done: { result: { ok: false, errors: [{ message }], log: run.log }, retry: false },
  })
  const json = run.files[YOSYS_OUTPUT_FILE]
  if (typeof json !== 'string') return fail(`Yosys produced no ${YOSYS_OUTPUT_FILE}`)
  const netlist = JSON.parse(json) as YosysNetlist<string>
  const topName = findTop(netlist, top)
  if (topName === undefined) {
    return fail(top ? `Top module "${top}" not found in netlist` : 'Could not determine the top module')
  }
  return { netlist, top: topName, log: run.log, bad: disallowedCellErrors(netlist) }
}

/**
 * SPEC Phase 6 mapping policy: 'direct' (keeps src) first; 'abc' only if direct mapping left a cell type
 * outside ALLOWED_CELLS. Exported for tests.
 */
export async function withMappingFallback(
  run: (mapping: GateMapping) => Promise<MappedRun>,
): Promise<MappedRun & { mapping?: GateMapping }> {
  const direct = await run('direct')
  if (direct.done || direct.bad.length === 0) return { ...direct, mapping: 'direct' }
  const abc = await run('abc')
  const types = [...new Set(direct.bad.map((e) => /cell type (\S+)/.exec(e.message)?.[1]))].join(', ')
  const note = `\n--- direct mapping left ${types}; retried with abc ---\n`
  // abc failed outright (unexpected): report the direct run's cell errors.
  if (abc.done) return { ...direct, mapping: 'direct' }
  return { ...abc, log: direct.log + note + abc.log, mapping: 'abc' }
}

async function synthOnce(
  source: string,
  top: string | undefined,
  frontend: SvFrontend,
  onProgress?: SynthProgress,
): Promise<Attempt<SynthResult>> {
  const r = await withMappingFallback((mapping) => runMapping(source, top, frontend, mapping, onProgress))
  if (r.done) return r.done
  if (r.bad.length > 0) return { result: { ok: false, errors: r.bad, log: r.log }, retry: false }
  const hierarchy = buildHierarchy(r.netlist, r.top) // needs the $scopeinfo cells
  stripMetadataCells(r.netlist)
  for (const mod of Object.values(r.netlist.modules)) sortPortsBySource(mod)
  const netlist = r.netlist as YosysNetlist
  return { result: { ok: true, netlist, top: r.top, hierarchy, log: r.log }, retry: false }
}
