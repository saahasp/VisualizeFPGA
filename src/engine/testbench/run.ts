// Phase 9: run a parsed testbench on a Simulator, recording every step (SPEC.md § Phase 9).
import { MAX_TB_CYCLES } from '../../shared/types.ts'
import type { Logic, RunTestbenchFn, TbBit, TbCheck, TbCommand } from '../../shared/types.ts'
import { parseTestbench } from './parse.ts'

/** `==`: every non-'?' expected bit equals the actual bit (x only matches x). */
export function bitsMatch(expected: readonly TbBit[], actual: readonly Logic[]): boolean {
  if (expected.length !== actual.length) return false
  for (let i = 0; i < expected.length; i++) {
    if (expected[i] !== '?' && expected[i] !== actual[i]) return false
  }
  return true
}

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e))

export const runTestbench: RunTestbenchFn = (text, sim, recorder) => {
  const parsed = parseTestbench(text, sim.ports)
  if (!parsed.ok) return { ok: false, errors: parsed.errors }
  const commands: TbCommand[] = parsed.commands

  // The cycle limit is static (step counts are literals), so check it before running anything.
  let total = 0
  for (const c of commands) {
    if (c.kind !== 'step') continue
    total += c.count
    if (total > MAX_TB_CYCLES)
      return {
        ok: false,
        errors: [
          {
            line: c.line,
            message: `Too many cycles: the testbench would run ${total.toLocaleString('en-US')} or more (limit ${MAX_TB_CYCLES.toLocaleString('en-US')})`,
          },
        ],
      }
  }

  // The recorder may drop old samples (maxSamples), so count samples ourselves and convert absolute
  // indices to trace indices at the end.
  let taken = 0
  const sample = () => {
    recorder.sample()
    taken++
  }
  const checks: TbCheck[] = []
  let cycles = 0
  let line = 0
  try {
    recorder.clear()
    sim.reset()
    sample()
    for (const c of commands) {
      line = c.line
      switch (c.kind) {
        case 'set':
          sim.setInput(c.port, c.value)
          sample()
          break
        case 'step':
          // One sample per clock cycle, so the waveform shows every cycle.
          for (let k = 0; k < c.count; k++) {
            sim.step()
            sample()
          }
          cycles += c.count
          break
        case 'reset':
          sim.reset()
          sample()
          break
        case 'check': {
          // The current values are those of the latest sample (checks don't change state).
          const actual = sim.getPortValues()[c.port].slice()
          const eq = bitsMatch(c.expected, actual)
          const check: TbCheck = {
            line: c.line,
            port: c.port,
            op: c.op,
            expected: c.expected,
            actual,
            pass: c.op === '==' ? eq : !eq,
            sample: taken - 1,
            cycle: sim.cycle,
          }
          if (c.message !== undefined) check.message = c.message
          checks.push(check)
          break
        }
      }
    }
  } catch (e) {
    // Not a user error (the parser validated ports and widths), but never throw from here.
    return { ok: false, errors: [{ line, message: `Simulator error: ${errorMessage(e)}` }] }
  }

  const dropped = taken - recorder.trace.samples.length
  if (dropped > 0) for (const c of checks) c.sample -= dropped
  const passed = checks.filter((c) => c.pass).length
  return {
    ok: true,
    checks,
    passed,
    failed: checks.length - passed,
    samples: recorder.trace.samples.length,
    cycles,
  }
}
