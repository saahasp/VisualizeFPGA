// Differential tests: gate-level simulator vs placed iCE40 simulator vs Icarus Verilog (original RTL).
//
// Every design gets the same deterministic random stimulus (reset first, then random inputs each cycle, the
// clock pulsed by the harness) in all three simulators, and the outputs are compared before and after every
// clock pulse. See harness.ts for the exact protocol and the documented behaviour differences: our
// simulators power up flops at 0 and fold Z into X while Icarus starts at X, so the reset cycle (or, for
// designs without a reset, the first capturing edge) is never compared.
//
// The Icarus half is skipped when `iverilog` is not on PATH (macOS: `brew install icarus-verilog`).
import { beforeAll, describe, expect, it } from 'vitest'
import { pnrCore } from '../../src/engine/pnr/pnrCore.ts'
import { createIce40Simulator, createSimulator } from '../../src/engine/sim/index.ts'
import { synthCore } from '../../src/engine/synth/synthCore.ts'
import type { PlacedDesign, Simulator, YosysNetlist } from '../../src/shared/types.ts'
import { DESIGNS, type DiffDesign } from './designs.ts'
import {
  type ClockSpec,
  type PulseMode,
  type Stimulus,
  firstCompared,
  firstMismatch,
  makeStimulus,
  makeTestbench,
  runOurs,
} from './harness.ts'
import { hasIcarus, runIcarus } from './icarus.ts'

const ICARUS = hasIcarus()
const CYCLES = 500

async function build(d: DiffDesign): Promise<{ netlist: YosysNetlist; placed: PlacedDesign }> {
  if (d.fixture) return d.fixture
  const [syn, pnr] = await Promise.all([synthCore(d.source, d.top), pnrCore(d.source, d.top)])
  if (!syn.ok) throw new Error(`synth ${d.name}: ${syn.errors.map((e) => e.message).join('; ')}`)
  if (!pnr.ok) throw new Error(`pnr ${d.name}: ${pnr.errors.map((e) => e.message).join('; ')}`)
  return { netlist: syn.netlist, placed: pnr.design }
}

DESIGNS.forEach((d, index) => {
  describe(`differential: ${d.name}`, () => {
    let gate: Simulator
    let ice: Simulator
    let clock: ClockSpec | undefined
    let stim: Stimulus
    let from: number
    let icarus: string[] | undefined

    beforeAll(async () => {
      const { netlist, placed } = await build(d)
      gate = createSimulator(netlist, d.top)
      ice = createIce40Simulator(placed)
      const recognized = gate.ports.find((p) => p.isClock && p.width === 1)
      clock = d.clock ?? (recognized && { port: recognized.name, bit: 0 })
      const rst = gate.ports.find((p) => p.direction === 'input' && p.name === 'rst')
      const reset = d.reset === null ? undefined : (d.reset ?? (rst && { port: 'rst', active: 1 as const }))
      const warmup = d.warmup ?? (clock ? 1 : 0)
      stim = makeStimulus(gate.ports, { clock, reset, warmup, cycles: CYCLES, seed: 7000 + index })
      from = firstCompared(warmup, clock !== undefined)
    })

    const icarusLines = () => (icarus ??= runIcarus(d.source, makeTestbench(d.top, gate.ports, stim, clock)))

    it('both simulators expose the same ports', () => {
      const shape = (s: Simulator) => s.ports.map((p) => [p.name, p.direction, p.width])
      expect(shape(ice)).toEqual(shape(gate))
    })

    // Step (what the app's Step button does) and a manual pulse of the clock bit must agree. This catches
    // a stepping bug even when Icarus is unavailable. (Combinational designs: both are no-ops.)
    const stepKnown = d.knownFail?.find((k) => k.mode === 'step')
    ;(stepKnown ? it.fails : it)(
      `step() and a manual pulse of the clock bit agree${stepKnown ? ` (KNOWN BUG: ${stepKnown.reason})` : ''}`,
      () => {
        for (const sim of [gate, ice]) {
          const a = runOurs(sim, stim, clock, 'step')
          const b = runOurs(sim, stim, clock, 'manual')
          expect(firstMismatch(a, b, 0, stim, clock !== undefined)).toBeUndefined()
        }
      },
    )

    const modes: PulseMode[] = ['step', 'manual']
    for (const mode of modes) {
      const known = d.knownFail?.find((k) => k.mode === mode)
      const vsIcarus = known ? it.fails : it
      const label = (what: string) => `${what} [${mode}]${known ? ` (KNOWN BUG: ${known.reason})` : ''}`

      it(`gate vs iCE40 [${mode}]`, () => {
        const g = runOurs(gate, stim, clock, mode)
        const i = runOurs(ice, stim, clock, mode)
        expect(firstMismatch(g, i, from, stim, clock !== undefined)).toBeUndefined()
      })

      const skip = !ICARUS || d.noIcarus !== undefined
      describe.skipIf(skip)(`vs Icarus Verilog${d.noIcarus ? ` (skipped: ${d.noIcarus})` : ''}`, () => {
        vsIcarus(label('gate vs Icarus'), () => {
          const g = runOurs(gate, stim, clock, mode)
          expect(firstMismatch(g, icarusLines(), from, stim, clock !== undefined)).toBeUndefined()
        })
        vsIcarus(label('iCE40 vs Icarus'), () => {
          const i = runOurs(ice, stim, clock, mode)
          expect(firstMismatch(i, icarusLines(), from, stim, clock !== undefined)).toBeUndefined()
        })
      })
    }
  })
})
