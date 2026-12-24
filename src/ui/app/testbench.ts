// Phase 9: testbench text helpers for the UI (formatting results, default testbench per design). Pure.
import { EXAMPLES, type Example } from '../../shared/examples.ts'
import type { Logic, TbBit, TbCheck, TestbenchResult } from '../../shared/types.ts'
import type { TbMismatch, TbOutcome } from './timeline.ts'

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

/** Status of one simulator's run for the results header. */
export interface TbStatus {
  kind: 'pass' | 'fail' | 'pending' | 'unavailable' | 'error'
  text: string
}

const statusOf = (r: TestbenchResult): TbStatus =>
  r.ok
    ? { kind: r.failed ? 'fail' : 'pass', text: summarize(r) }
    : { kind: 'error', text: r.errors[0]?.message ?? 'error' }

/** Gate-level result: "7 passed" / "6 passed, 1 failed". */
export const gateStatus = (o: TbOutcome): TbStatus => statusOf(o.gate)

/**
 * iCE40 ("FPGA") result. `placement`: the place & route state, since the timeline only knows the iCE40
 * simulator has not arrived (pending while placing; unavailable when placement failed, did not run, or the
 * placed design has cells the iCE40 simulator cannot model).
 */
export function fpgaStatus(
  o: TbOutcome,
  placement: 'idle' | 'running' | 'ok' | 'failed' | 'unsimulated',
): TbStatus {
  const ice = o.ice
  if (ice.state === 'done') return statusOf(ice.result)
  if (ice.state === 'running') {
    const pct = ice.totalCycles ? Math.floor((100 * ice.cycles) / ice.totalCycles) : 0
    return { kind: 'pending', text: `checking… ${pct}%` }
  }
  if (ice.state === 'skipped') return { kind: 'unavailable', text: 'not run' }
  if (placement === 'failed') return { kind: 'unavailable', text: 'unavailable (place & route failed)' }
  if (placement === 'unsimulated')
    return { kind: 'unavailable', text: 'unavailable (the iCE40 simulator cannot model this design)' }
  if (placement === 'running') return { kind: 'pending', text: 'pending (placing on the iCE40…)' }
  if (placement === 'ok') return { kind: 'pending', text: 'pending' }
  return { kind: 'unavailable', text: 'unavailable (not placed)' }
}

/** "count: gate 4'b0101, FPGA 4'b0100 at cycle 6 (line 7)". */
export function describeMismatch(m: TbMismatch): string {
  const others = m.ports.filter((p) => p !== m.port)
  return (
    `${m.port}: gate ${formatBits(m.gate)}, FPGA ${formatBits(m.ice)} at cycle ${m.cycle} (line ${m.line})` +
    (others.length ? `; other outputs differ too: ${others.join(', ')}` : '')
  )
}
