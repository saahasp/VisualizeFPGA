// MOCK synthesizer — stands in for src/engine/synth until integration. Delete this folder afterwards.
// Returns the pre-synthesized fixture for a bundled example; anything else is an ok:false result.
import { EXAMPLES } from '../../../shared/examples.ts'
import type { SynthesizeFn, SynthError } from '../../../shared/types.ts'

const norm = (s: string) => s.replace(/\r\n/g, '\n').trim()

export const mockSynthesize: SynthesizeFn = async (source, top) => {
  await new Promise((r) => setTimeout(r, 250)) // let the busy state show
  const ex = EXAMPLES.find((e) => norm(e.source) === norm(source) && (!top || top === e.name))
  if (ex) return { ok: true, netlist: ex.fixture, top: ex.name, log: `[mock] using fixture ${ex.name}.json` }

  const errors: SynthError[] = []
  const lines = source.split('\n')
  const moduleLine = lines.findIndex((l) => /\bmodule\b/.test(l))
  if (moduleLine < 0) errors.push({ message: 'syntax error: no module declaration found', line: 1 })
  const endLine = lines.findIndex((l) => /\bendmodule\b/.test(l))
  if (moduleLine >= 0 && endLine < 0)
    errors.push({ message: "syntax error, missing 'endmodule'", line: lines.length })
  errors.push({
    message:
      'Mock synthesizer: only the unmodified bundled examples can be synthesized until the engine lands',
    line: moduleLine >= 0 ? moduleLine + 1 : undefined,
  })
  return {
    ok: false,
    errors,
    log: errors.map((e) => `design.sv:${e.line ?? '?'}: ERROR: ${e.message}`).join('\n'),
  }
}
