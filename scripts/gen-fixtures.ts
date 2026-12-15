// Regenerate fixtures from examples/*.sv, following the runtime frontend policy (SPEC Phase 5):
//   tests/fixtures/<name>.json               gate-level netlist (buildYosysScript, slang)
//   tests/fixtures/ice40/<name>.placed.json  nextpnr-ice40 placed netlist (slang)
//   tests/fixtures/analysis/<name>.json      word-level FSM-D analysis (read_verilog, slang fallback)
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
  ICE40_SYNTH_FILE,
} from '../src/shared/ice40.ts'
import { parsePlacedDesign } from '../src/shared/placed.ts'
import {
  buildYosysScript,
  isAllowedCell,
  sortPortsBySource,
  type SvFrontend,
  YOSYS_INPUT_FILE,
  YOSYS_OUTPUT_FILE,
} from '../src/shared/yosys.ts'

const quiet = { stdout: () => {}, stderr: () => {}, fetchProgress: () => {} }
mkdirSync('tests/fixtures/ice40', { recursive: true })
mkdirSync('tests/fixtures/analysis', { recursive: true })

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

for (const file of readdirSync('examples').filter((f) => f.endsWith('.sv'))) {
  const top = basename(file, '.sv') // convention: top module name == file name
  const source = readFileSync(`examples/${file}`, 'utf8')

  const out = await yosys(buildYosysScript(top, 'slang'), source)
  const json = JSON.parse(out[YOSYS_OUTPUT_FILE])
  sortPortsBySource(json.modules[top])
  for (const c of Object.values(json.modules[top].cells) as { type: string }[]) {
    if (!isAllowedCell(c.type)) throw new Error(`${file}: disallowed cell ${c.type}`)
  }
  writeFileSync(`tests/fixtures/${top}.json`, JSON.stringify(json, null, 2) + '\n')

  const syn = await yosys(buildIce40YosysScript(top, 'slang'), source)
  const synJson = JSON.parse(syn[ICE40_SYNTH_FILE])
  sortPortsBySource(synJson.modules[top])
  const placed = (await runNextpnrIce40(
    buildNextpnrArgs(),
    { [ICE40_SYNTH_FILE]: syn[ICE40_SYNTH_FILE] },
    quiet,
  )) as Files
  const placedJson = JSON.parse(placed[ICE40_PLACED_FILE])
  const design = parsePlacedDesign(placedJson, top, Object.keys(synJson.modules[top].ports))
  writeFileSync(`tests/fixtures/ice40/${top}.placed.json`, JSON.stringify(placedJson) + '\n')

  const ana = await firstOk(['verilog', 'slang'], (f) => yosys(buildAnalysisScript(top, f), source))
  const anaJson = JSON.parse(ana.files[ANALYSIS_FILE])
  sortPortsBySource(anaJson.modules[top])
  const fsms = parseFsms(anaJson, top) // throws if anything unexpected
  writeFileSync(`tests/fixtures/analysis/${top}.json`, JSON.stringify(anaJson) + '\n')

  const fsmText = fsms.map((f) => `${f.name}: ${f.states.map((s) => s.name ?? s.code).join('/')}`).join(', ')
  console.log(
    `${top}: ${Object.keys(json.modules[top].cells).length} gates, ${design.utilization.logicCells} LCs, ` +
      `ports ${Object.keys(json.modules[top].ports).join(',')}; analysis via ${ana.frontend}; ` +
      `FSMs: ${fsmText || 'none'}`,
  )
}
