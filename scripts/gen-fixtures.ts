// Regenerate tests/fixtures/*.json from examples/*.sv using the canonical Yosys script.
// Usage: npm run fixtures
import { runYosys } from '@yowasp/yosys'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { buildYosysScript, isAllowedCell, YOSYS_INPUT_FILE, YOSYS_OUTPUT_FILE } from '../src/shared/yosys.ts'

for (const file of readdirSync('examples').filter((f) => f.endsWith('.sv'))) {
  const top = basename(file, '.sv') // convention: top module name == file name
  const out = (await runYosys(
    ['-q', '-p', buildYosysScript(top)],
    {
      [YOSYS_INPUT_FILE]: readFileSync(`examples/${file}`, 'utf8'),
    },
    { stderr: () => {} },
  )) as Record<string, string>
  const json = JSON.parse(out[YOSYS_OUTPUT_FILE])
  for (const c of Object.values(json.modules[top].cells) as { type: string }[]) {
    if (!isAllowedCell(c.type)) throw new Error(`${file}: disallowed cell ${c.type}`)
  }
  writeFileSync(`tests/fixtures/${top}.json`, JSON.stringify(json, null, 2) + '\n')
  console.log(`wrote tests/fixtures/${top}.json`)
}
