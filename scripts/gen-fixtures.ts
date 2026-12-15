// Regenerate fixtures from examples/*.sv, following the runtime frontend policy (SPEC Phase 5):
//   tests/fixtures/<name>.json               gate-level netlist (buildYosysScript, slang; $scopeinfo removed)
//   tests/fixtures/hierarchy/<name>.json     module instance tree (buildHierarchy, Phase 6)
//   tests/fixtures/ice40/<name>.placed.json  nextpnr-ice40 placed netlist (slang)
//   tests/fixtures/ice40/<name>.timing.json  nextpnr-ice40 --report (Phase 10)
//   tests/fixtures/analysis/<name>.json      word-level FSM-D analysis (read_verilog, slang fallback)
//   tests/fixtures/meta.json                 per flow: frontend + warnings from the engine cores (Phase 7)
// Every netlist gets sortPortsBySource, like the engine does. Usage: npm run fixtures
import { runNextpnrIce40 } from '@yowasp/nextpnr-ice40'
import { runYosys } from '@yowasp/yosys'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { ANALYSIS_FILE, buildAnalysisScript, parseFsms } from '../src/shared/fsm.ts'
import {
  buildIce40YosysScript,
  buildNextpnrArgs,
  ICE40_PLACED_FILE,
  ICE40_REPORT_FILE,
  ICE40_SYNTH_FILE,
} from '../src/shared/ice40.ts'
import { buildHierarchy, SCOPEINFO_CELL, stripMetadataCells } from '../src/shared/hierarchy.ts'
import { parsePlacedDesign } from '../src/shared/placed.ts'
import type { ExampleMeta, FlowMeta, YosysNetlist } from '../src/shared/types.ts'
import { analysisCore } from '../src/engine/analysis/analysisCore.ts'
import { pnrCore } from '../src/engine/pnr/pnrCore.ts'
import { synthCore } from '../src/engine/synth/synthCore.ts'
import {
  buildYosysScript,
  type GateMapping,
  isAllowedCell,
  sortPortsBySource,
  type SvFrontend,
  YOSYS_INPUT_FILE,
  YOSYS_OUTPUT_FILE,
} from '../src/shared/yosys.ts'

const quiet = { stdout: () => {}, stderr: () => {}, fetchProgress: () => {} }
mkdirSync('tests/fixtures/ice40', { recursive: true })
mkdirSync('tests/fixtures/analysis', { recursive: true })
mkdirSync('tests/fixtures/hierarchy', { recursive: true })

type Files = Record<string, string>
const yosys = async (script: string, source: string) =>
  (await runYosys(['-q', '-p', script], { [YOSYS_INPUT_FILE]: source }, quiet)) as Files

/** Run with each frontend in order; return the first that succeeds. */
async function firstOk(frontends: SvFrontend[], run: (f: SvFrontend) => Promise<Files>) {
  let last: unknown
  for (const f of frontends) {
    try {
      return { files: await run(f), frontend: f }
    } catch (e) {
      last = e
    }
  }
  throw last
}

/** Gate-level netlist, ports sorted; undefined if a disallowed cell type remains. */
async function gateNetlist(top: string, source: string, mapping: GateMapping) {
  const out = await yosys(buildYosysScript(top, 'slang', mapping), source)
  const json = JSON.parse(out[YOSYS_OUTPUT_FILE]) as YosysNetlist<string>
  sortPortsBySource(json.modules[top])
  const bad = Object.values(json.modules[top].cells).filter(
    (c) => c.type !== SCOPEINFO_CELL && !isAllowedCell(c.type),
  )
  return bad.length ? undefined : json
}

const meta: Record<string, ExampleMeta> = {}
/** Frontend + warnings of an engine result with default options (what precomputed results must show). */
function flowMeta(
  name: string,
  flow: string,
  r: { ok: boolean; frontend?: FlowMeta['frontend']; warnings?: FlowMeta['warnings'] },
): FlowMeta {
  if (!r.ok || !r.frontend) throw new Error(`${name}: engine ${flow} failed or reported no frontend`)
  return { frontend: r.frontend, warnings: r.warnings ?? [] }
}

for (const file of readdirSync('examples').filter((f) => f.endsWith('.sv'))) {
  const top = basename(file, '.sv') // convention: top module name == file name
  const source = readFileSync(`examples/${file}`, 'utf8')

  // Same policy as the engine: direct mapping (keeps src), ABC only if a disallowed cell type remains.
  let mapping: GateMapping = 'direct'
  let json = await gateNetlist(top, source, mapping)
  if (!json) json = await gateNetlist(top, source, (mapping = 'abc'))
  if (!json) throw new Error(`${file}: disallowed cells even with abc`)
  const hierarchy = buildHierarchy(json, top)
  stripMetadataCells(json)
  writeFileSync(`tests/fixtures/${top}.json`, JSON.stringify(json, null, 2) + '\n')
  writeFileSync(`tests/fixtures/hierarchy/${top}.json`, JSON.stringify(hierarchy, null, 2) + '\n')

  const syn = await yosys(buildIce40YosysScript(top, 'slang'), source)
  const synJson = JSON.parse(syn[ICE40_SYNTH_FILE])
  sortPortsBySource(synJson.modules[top])
  const placed = (await runNextpnrIce40(
    buildNextpnrArgs(),
    { [ICE40_SYNTH_FILE]: syn[ICE40_SYNTH_FILE] },
    quiet,
  )) as Files
  const placedJson = JSON.parse(placed[ICE40_PLACED_FILE])
  const reportJson = JSON.parse(placed[ICE40_REPORT_FILE])
  const design = parsePlacedDesign(placedJson, top, Object.keys(synJson.modules[top].ports), reportJson)
  writeFileSync(`tests/fixtures/ice40/${top}.placed.json`, JSON.stringify(placedJson) + '\n')
  writeFileSync(`tests/fixtures/ice40/${top}.timing.json`, JSON.stringify(reportJson, null, 1) + '\n')

  const ana = await firstOk(['verilog', 'slang'], (f) => yosys(buildAnalysisScript(top, f), source))
  const anaJson = JSON.parse(ana.files[ANALYSIS_FILE])
  sortPortsBySource(anaJson.modules[top])
  const fsms = parseFsms(anaJson, top) // throws if anything unexpected
  writeFileSync(`tests/fixtures/analysis/${top}.json`, JSON.stringify(anaJson) + '\n')

  // Phase 7: record what the engine itself reports with default options, and check it agrees.
  const [s, p, a] = [await synthCore(source), await pnrCore(source), await analysisCore(source)]
  if (
    s.ok &&
    Object.keys(s.netlist.modules[top].cells).length !== Object.keys(json.modules[top].cells).length
  )
    throw new Error(`${file}: engine synth differs from the fixture`)
  meta[top] = {
    synth: flowMeta(top, 'synth', s),
    pnr: flowMeta(top, 'pnr', p),
    analysis: flowMeta(top, 'analysis', a),
  }

  const fsmText = fsms.map((f) => `${f.name}: ${f.states.map((s) => s.name ?? s.code).join('/')}`).join(', ')
  console.log(
    `${top}: ${Object.keys(json.modules[top].cells).length} gates, ${design.utilization.logicCells} LCs, ` +
      `ports ${Object.keys(json.modules[top].ports).join(',')}; analysis via ${ana.frontend}; ` +
      `FSMs: ${fsmText || 'none'}; mapping ${mapping}; ` +
      `instances ${countInstances(hierarchy)}, gates with src ${withSrc(json, top)}`,
  )
}

function countInstances(n: { children: { children: unknown[] }[] }): number {
  return n.children.reduce((k, c) => k + 1 + countInstances(c as typeof n), 0)
}
function withSrc(json: YosysNetlist<string>, top: string) {
  const cells = Object.values(json.modules[top].cells)
  return `${cells.filter((c) => c.attributes?.src).length}/${cells.length}`
}

writeFileSync('tests/fixtures/meta.json', JSON.stringify(meta, null, 2) + '\n')
