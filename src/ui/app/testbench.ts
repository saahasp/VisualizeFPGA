// Phase 9: testbench text helpers for the UI (formatting results, default testbench per design). Pure.
import { EXAMPLES, type Example } from '../../shared/examples.ts'
import type { Logic, TbBit, TbCheck, TestbenchResult } from '../../shared/types.ts'

/** Testbench for a design that isn't a bundled example. */
export const STARTER_TESTBENCH = `# Testbench: one command per line (';' separates commands, # or // starts a comment)
#   set <input> = <value>     step [n]     reset     check <port> == <value> ["message"]
reset
`

/** The testbench a design starts with: the example's own when `source` is an unedited example. */
export function defaultTestbench(source: string, examples: readonly Example[] = EXAMPLES): string {
  return examples.find((e) => e.source === source)?.testbench ?? STARTER_TESTBENCH
}

/** Sized Verilog literal, MSB first: [0,0,1,0] -> "4'b0100"; 1-bit values are plain "1". */
export function formatBits(bits: readonly (Logic | TbBit)[]): string {
  const s = bits
    .map((b) => String(b))
    .reverse()
    .join('')
  return bits.length === 1 ? s : `${bits.length}'b${s}`
}

/** "expected 4'b0100, got 4'b0000 at cycle 7" (or "expected != …" for a failing != check). */
export function describeCheck(c: TbCheck): string {
  const exp = `${c.op === '!=' ? '!= ' : ''}${formatBits(c.expected)}`
  return c.pass
    ? `${c.port} ${c.op} ${formatBits(c.expected)} at cycle ${c.cycle}`
    : `expected ${exp}, got ${formatBits(c.actual)} at cycle ${c.cycle}`
}

/** "7 passed, 1 failed" / "3 passed" / "no checks". */
export function summarize(r: Extract<TestbenchResult, { ok: true }>): string {
  if (!r.checks.length) return 'no checks'
  return r.failed ? `${r.passed} passed, ${r.failed} failed` : `${r.passed} passed`
}

/** Per line: 'fail' if any check on it failed, else 'pass'. */
export function lineStatus(checks: readonly TbCheck[]): Map<number, 'pass' | 'fail'> {
  const m = new Map<number, 'pass' | 'fail'>()
  for (const c of checks) if (!c.pass || !m.has(c.line)) m.set(c.line, c.pass ? 'pass' : 'fail')
  return m
}
