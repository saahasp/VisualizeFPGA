// Regenerate tests/fixtures/timing/: raw nextpnr-ice40 --report JSON for three tiny designs that pin down the
// Timing panel's headline (combinational gate, lone DFF with no reg-to-reg path, feedback counter).
// Same Yosys script and nextpnr args (seed) as the engine. Usage: node scripts/gen-timing-fixtures.ts
import { runNextpnrIce40 } from '@yowasp/nextpnr-ice40'
import { runYosys } from '@yowasp/yosys'
import { mkdirSync, writeFileSync } from 'node:fs'
import {
  buildIce40YosysScript,
  buildNextpnrArgs,
  ICE40_REPORT_FILE,
  ICE40_SYNTH_FILE,
} from '../src/shared/ice40.ts'
import { YOSYS_INPUT_FILE } from '../src/shared/yosys.ts'

const quiet = { stdout: () => {}, stderr: () => {}, fetchProgress: () => {} }
type Files = Record<string, string>

const DESIGNS: Record<string, string> = {
  comb_gate: 'module comb_gate(input a, b, output y);\n  assign y = a & b;\nendmodule\n',
  lone_dff: 'module lone_dff(input clk, d, output reg q);\n  always @(posedge clk) q <= d;\nendmodule\n',
  feedback_counter:
    "module feedback_counter(input clk, output reg [3:0] count);\n  always @(posedge clk) count <= count + 4'd1;\nendmodule\n",
}

mkdirSync('tests/fixtures/timing', { recursive: true })
for (const [top, source] of Object.entries(DESIGNS)) {
  const script = buildIce40YosysScript(top, 'slang')
  const syn = (await runYosys(['-q', '-p', script], { [YOSYS_INPUT_FILE]: source }, quiet)) as Files
  const files = { [ICE40_SYNTH_FILE]: syn[ICE40_SYNTH_FILE] }
  const out = (await runNextpnrIce40(buildNextpnrArgs(), files, quiet)) as Files
  const report = JSON.parse(out[ICE40_REPORT_FILE])
  writeFileSync(`tests/fixtures/timing/${top}.sv`, source)
  writeFileSync(`tests/fixtures/timing/${top}.timing.json`, JSON.stringify(report, null, 1) + '\n')
  console.log(`${top}: fmax ${JSON.stringify(report.fmax)}, ${report.critical_paths.length} paths`)
}
