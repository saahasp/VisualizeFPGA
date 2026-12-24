// Phase 9: run a parsed testbench on a Simulator, recording every step (SPEC.md § Phase 9).
import { MAX_TB_CYCLES } from '../../shared/types.ts'
import type {
  Logic,
  RunTestbenchFn,
  StartTestbenchFn,
  TbBit,
  TbCheck,
  TbCommand,
  TbError,
  TbRunner,
  TestbenchResult,
} from '../../shared/types.ts'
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
  const r = startTestbench(text, sim, recorder)
  r.advance()
  return r.result()
}

/** A run that has not started (or cannot): parse or cycle-limit errors. */
function failed(errors: TbError[], totalCycles = 0): TbRunner {
  const result: TestbenchResult = { ok: false, errors }
  return { done: true, taken: 0, cycles: 0, totalCycles, line: 0, advance: () => true, result: () => result }
}

/** Resumable version of runTestbench: same commands and samples, run `advance(n)` samples at a time. */
export const startTestbench: StartTestbenchFn = (text, sim, recorder, opts = {}) => {
  const parsed = parseTestbench(text, sim.ports)
  if (!parsed.ok) return failed(parsed.errors)
  const commands: TbCommand[] = parsed.commands

  // The cycle limit is static (step counts are literals), so check it before running anything.
  let total = 0
  for (const c of commands) {
    if (c.kind !== 'step') continue
    total += c.count
    if (total > MAX_TB_CYCLES)
      return failed([
        {
          line: c.line,
          message: `Too many cycles: the testbench would run ${total.toLocaleString('en-US')} or more (limit ${MAX_TB_CYCLES.toLocaleString('en-US')})`,
        },
      ])
  }

  // The recorder may drop old samples (maxSamples), so count samples ourselves and convert absolute
  // indices to trace indices in result().
  let taken = 0
  const sample = () => {
    recorder.sample()
    taken++
  }
  const checks: TbCheck[] = []
  let cycles = 0
  let line = 0
  let started = false
  /** Next command, and the steps still to run of it when it is a `step`. */
  let pc = 0
  let stepsLeft = -1
  let error: TbError | null = null
  let final: TestbenchResult | null = null

  const finish = (): TestbenchResult => {
    if (error) return { ok: false, errors: [error] }
    const dropped = taken - recorder.trace.samples.length
    const out = checks.map((c) => ({ ...c, sample: c.sample - Math.max(0, dropped) }))
    const passed = out.filter((c) => c.pass).length
    return {
      ok: true,
      checks: out,
      passed,
      failed: out.length - passed,
      samples: recorder.trace.samples.length,
      cycles,
    }
  }

  const runner: TbRunner = {
    get done() {
      return final !== null
    },
    get taken() {
      return taken
    },
    get cycles() {
      return cycles
    },
    totalCycles: total,
    get line() {
      return line
    },
    advance(maxSamples = Infinity) {
      if (final) return true
      const stopAt = taken + Math.max(1, maxSamples)
      try {
        if (!started) {
          started = true
          recorder.clear()
          sim.reset()
          sample()
        }
        while (pc < commands.length && taken < stopAt) {
          const c = commands[pc]
          line = c.line
          switch (c.kind) {
            case 'set':
              sim.setInput(c.port, c.value)
              sample()
              pc++
              break
            case 'step':
              // One sample per clock cycle, so the waveform shows every cycle.
              if (stepsLeft < 0) stepsLeft = c.count
              while (stepsLeft > 0 && taken < stopAt) {
                sim.step()
                cycles++
                stepsLeft--
                sample()
              }
              if (stepsLeft === 0) {
                stepsLeft = -1
                pc++
              }
              break
            case 'reset':
              sim.reset()
              sample()
              pc++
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
              opts.onCheck?.(check)
              pc++
              break
            }
          }
        }
      } catch (e) {
        // Not a user error (the parser validated ports and widths), but never throw from here.
        error = { line, message: `Simulator error: ${errorMessage(e)}` }
      }
      if (error || pc >= commands.length) final = finish()
      return final !== null
    },
    result: () => final ?? finish(),
  }
  return runner
}
