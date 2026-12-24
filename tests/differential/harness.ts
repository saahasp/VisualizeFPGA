// Differential-test harness (not a test file): one deterministic stimulus, three simulators.
//
// (a) the gate-level simulator (createSimulator), (b) the placed iCE40 simulator (createIce40Simulator) and
// (c) Icarus Verilog running the ORIGINAL RTL under a generated SystemVerilog testbench. (a) and (b) share the
// kernel and its scheduling, so only (c) can catch a bug common to both.
//
// One "cycle" = drive every data input, settle, sample the outputs ("pre"); then, if the design has a clock,
// pulse it 1 -> 0 exactly like Simulator.step() does, settle, sample again ("post"). A negedge flop therefore
// captures on the falling half of the pulse in all three simulators.
//
// Known, intentional behaviour differences (so we only compare where they cannot matter):
// - Our simulators power up every flop at 0 (its `init` if present, matching iCE40 silicon); Icarus starts
//   every variable at X. Cycles before `warmup` (the reset cycle, or the first capturing edge for designs
//   without a reset) are therefore never compared.
// - Our simulators fold Z into X; Icarus output is normalized the same way (z -> x) before comparing.
// - Icarus does not elaborate every construct our flow accepts (e.g. sv_alu's interface + assignment
//   pattern): such designs carry an `iverilog` skip reason and are only checked gate vs iCE40.
import type { Logic, PortInfo, Simulator } from '../../src/shared/types.ts'

/** Which input bit the harness pulses each cycle. `bit` > 0 or a wide port means a packed clock. */
export interface ClockSpec {
  port: string
  bit: number
}

/** How the harness produces the clock pulse on our simulators. */
export type PulseMode =
  /** Simulator.step(): what the app's Step button does (pulses the bits the kernel recognized as clocks). */
  | 'step'
  /** Two setInput() calls on the clock bit only (1 then 0): exercises edge detection directly. */
  | 'manual'

export interface StimulusSpec {
  clock?: ClockSpec
  /** Synchronous reset input; asserted in cycle 0 and then occasionally at random. */
  reset?: { port: string; active: 0 | 1 }
  /** Cycles (from 0) whose samples are not compared (Icarus X vs our 0 at power-up). */
  warmup: number
  cycles: number
  seed: number
  /** Probability of a random mid-run reset per cycle (default 0.03). */
  resetRate?: number
}

/** Values of every input port, per cycle. The clock bit is always 0 here; the harness pulses it. */
export type Stimulus = Record<string, number>[]

/** Small seeded PRNG (mulberry32); our own copy so the harness doesn't depend on engine test helpers. */
export function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const inputsOf = (ports: readonly PortInfo[]) => ports.filter((p) => p.direction === 'input')
const outputsOf = (ports: readonly PortInfo[]) => ports.filter((p) => p.direction === 'output')

/** Deterministic random stimulus: cycle 0 holds reset (other inputs 0), then random values every cycle. */
export function makeStimulus(ports: readonly PortInfo[], spec: StimulusSpec): Stimulus {
  const rand = rng(spec.seed)
  const resetRate = spec.resetRate ?? 0.03
  const stim: Stimulus = []
  for (let c = 0; c < spec.cycles; c++) {
    const v: Record<string, number> = {}
    for (const p of inputsOf(ports)) {
      if (spec.reset && p.name === spec.reset.port) {
        const on = c === 0 || rand() < resetRate
        v[p.name] = on ? spec.reset.active : 1 - spec.reset.active
        continue
      }
      // Width <= 16 in every design here, so a double holds the value exactly.
      let x = c === 0 && spec.reset ? 0 : Math.floor(rand() * 2 ** p.width)
      if (spec.clock && p.name === spec.clock.port) x &= ~(1 << spec.clock.bit)
      v[p.name] = x
    }
    stim.push(v)
  }
  return stim
}

/** MSB-first bit string, like Verilog's %b ('x' for unknown). */
export function fmt(bits: readonly Logic[]): string {
  return bits
    .map((b) => (b === 'x' ? 'x' : String(b)))
    .reverse()
    .join('')
}

/** One sample line: every output port, in port order, separated by spaces. */
function sample(sim: Simulator): string {
  const out = sim.getOutputs()
  return outputsOf(sim.ports)
    .map((p) => fmt(out[p.name]))
    .join(' ')
}

/** Drive one of our simulators; returns 1 (combinational) or 2 (clocked) sample lines per cycle. */
export function runOurs(
  sim: Simulator,
  stim: Stimulus,
  clock: ClockSpec | undefined,
  mode: PulseMode,
): string[] {
  sim.reset()
  const lines: string[] = []
  for (const v of stim) {
    for (const p of inputsOf(sim.ports)) {
      if (clock && p.name === clock.port && p.width === 1) continue // the harness owns a 1-bit clock port
      sim.setInput(p.name, v[p.name])
    }
    lines.push(sample(sim))
    if (!clock) continue
    if (mode === 'step') sim.step()
    else {
      const base = v[clock.port] ?? 0
      sim.setInput(clock.port, base | (1 << clock.bit))
      sim.setInput(clock.port, base)
    }
    lines.push(sample(sim))
  }
  return lines
}

/** A Verilog sized literal. */
const lit = (width: number, value: number) => `${width}'d${value}`
const sig = (name: string) => `tb_${name}`
const decl = (width: number) => (width > 1 ? `[${width - 1}:0] ` : '')

/**
 * The SystemVerilog testbench that applies `stim` to `top` exactly as runOurs does and prints one
 * `S <outputs...>` line per sample (outputs in `ports` order, %b, MSB first).
 */
export function makeTestbench(
  top: string,
  ports: readonly PortInfo[],
  stim: Stimulus,
  clock: ClockSpec | undefined,
): string {
  const ins = inputsOf(ports)
  const outs = outputsOf(ports)
  const display = `    $display("S${' %b'.repeat(outs.length)}"${outs.map((p) => `, ${sig(p.name)}`).join('')});`
  const clkRef = clock
    ? ports.find((p) => p.name === clock.port)!.width > 1
      ? `${sig(clock.port)}[${clock.bit}]`
      : sig(clock.port)
    : ''
  const body: string[] = []
  stim.forEach((v, c) => {
    body.push(`    // cycle ${c}`)
    for (const p of ins) {
      if (clock && p.name === clock.port && p.width === 1) continue
      body.push(`    ${sig(p.name)} = ${lit(p.width, v[p.name])};`)
    }
    body.push('    #1;', display)
    if (clock) body.push(`    ${clkRef} = 1'b1; #1;`, `    ${clkRef} = 1'b0; #1;`, display)
  })
  return [
    '`timescale 1ns/1ns',
    'module tb;',
    ...ins.map((p) => `  logic ${decl(p.width)}${sig(p.name)} = '0;`),
    ...outs.map((p) => `  wire ${decl(p.width)}${sig(p.name)};`),
    `  ${top} dut (${ports.map((p) => `.${p.name}(${sig(p.name)})`).join(', ')});`,
    '  initial begin',
    '    #1;',
    ...body,
    '    $finish;',
    '  end',
    'endmodule',
    '',
  ].join('\n')
}

/** Parse Icarus output: the `S ...` lines, with z folded into x (as our simulators do). */
export function parseIcarus(stdout: string): string[] {
  return stdout
    .split('\n')
    .filter((l) => l.startsWith('S '))
    .map((l) => l.slice(2).trim().replace(/z/gi, 'x').replace(/X/g, 'x'))
}

/** Index of the first sample to compare: everything in cycles < warmup is skipped. */
export function firstCompared(warmup: number, clocked: boolean): number {
  return warmup * (clocked ? 2 : 1)
}

/** First differing sample at or after `from`, described with its cycle, phase and recent stimulus. */
export function firstMismatch(
  a: readonly string[],
  b: readonly string[],
  from: number,
  stim: Stimulus,
  clocked: boolean,
): string | undefined {
  if (a.length !== b.length) return `sample count differs: ${a.length} vs ${b.length}`
  for (let i = from; i < a.length; i++) {
    if (a[i] === b[i]) continue
    const cycle = clocked ? i >> 1 : i
    const phase = clocked ? (i & 1 ? 'after the clock pulse' : 'before the clock pulse') : 'settled'
    const recent = stim
      .slice(Math.max(0, cycle - 3), cycle + 1)
      .map((v, k) => `  cycle ${Math.max(0, cycle - 3) + k}: ${JSON.stringify(v)}`)
      .join('\n')
    return `cycle ${cycle} (${phase}): ${a[i]} vs ${b[i]}\nstimulus:\n${recent}`
  }
  return undefined
}
