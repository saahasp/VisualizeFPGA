// Regenerate fixtures from examples/*.sv:
//   tests/fixtures/<name>.json              gate-level netlist (buildYosysScript)
//   tests/fixtures/ice40/<name>.placed.json  nextpnr-ice40 placed netlist (Phase 3a flow)
//   tests/fixtures/analysis/<name>.json      word-level FSM-D analysis netlist (Phase 4 flow)
// Usage: npm run fixtures
import { runNextpnrIce40 } from '@yowasp/nextpnr-ice40'
import { runYosys } from '@yowasp/yosys'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import {
  buildIce40YosysScript,
  buildNextpnrArgs,
  ICE40_PLACED_FILE,
  ICE40_SYNTH_FILE,
} from '../src/shared/ice40.ts'
import { ANALYSIS_FILE, buildAnalysisScript, parseFsms } from '../src/shared/fsm.ts'
import { parsePlacedDesign } from '../src/shared/placed.ts'
import { buildYosysScript, isAllowedCell, YOSYS_INPUT_FILE, YOSYS_OUTPUT_FILE } from '../src/shared/yosys.ts'

const quiet = { stdout: () => {}, stderr: () => {}, fetchProgress: () => {} }
mkdirSync('tests/fixtures/ice40', { recursive: true })
mkdirSync('tests/fixtures/analysis', { recursive: true })

for (const file of readdirSync('examples').filter((f) => f.endsWith('.sv'))) {
  const top = basename(file, '.sv') // convention: top module name == file name
  const source = readFileSync(`examples/${file}`, 'utf8')

  const out = (await runYosys(
    ['-q', '-p', buildYosysScript(top)],
    { [YOSYS_INPUT_FILE]: source },
    quiet,
  )) as Record<string, string>
  const json = JSON.parse(out[YOSYS_OUTPUT_FILE])
  for (const c of Object.values(json.modules[top].cells) as { type: string }[]) {
    if (!isAllowedCell(c.type)) throw new Error(`${file}: disallowed cell ${c.type}`)
  }
  writeFileSync(`tests/fixtures/${top}.json`, JSON.stringify(json, null, 2) + '\n')

  const syn = (await runYosys(
    ['-q', '-p', buildIce40YosysScript(top)],
    { [YOSYS_INPUT_FILE]: source },
    quiet,
  )) as Record<string, string>
  const placed = (await runNextpnrIce40(
    buildNextpnrArgs(),
    { [ICE40_SYNTH_FILE]: syn[ICE40_SYNTH_FILE] },
    quiet,
  )) as Record<string, string>
  const placedJson = JSON.parse(placed[ICE40_PLACED_FILE])
  const portOrder = Object.keys(JSON.parse(syn[ICE40_SYNTH_FILE]).modules[top].ports)
  const design = parsePlacedDesign(placedJson, top, portOrder) // throws if anything unexpected
  writeFileSync(`tests/fixtures/ice40/${top}.placed.json`, JSON.stringify(placedJson) + '\n')
  const ana = (await runYosys(
    ['-q', '-p', buildAnalysisScript(top)],
    { [YOSYS_INPUT_FILE]: source },
    quiet,
  )) as Record<string, string>
  const anaJson = JSON.parse(ana[ANALYSIS_FILE])
  const fsms = parseFsms(anaJson, top) // throws if anything unexpected
  writeFileSync(`tests/fixtures/analysis/${top}.json`, JSON.stringify(anaJson) + '\n')
  const fsmText = fsms.map((f) => `${f.name}: ${f.states.map((s) => s.name ?? s.code).join('/')}`).join(', ')
  console.log(
    `${top}: ${Object.keys(json.modules[top].cells).length} gates, ${design.utilization.logicCells} LCs, ` +
      `FSMs: ${fsmText || 'none'}`,
  )
}
