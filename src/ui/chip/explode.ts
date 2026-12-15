// Values for an exploded LUT (the small gate-level netlist from synthesize(lutInitToVerilog(init), 'lut4')):
// a tiny combinational evaluator, so the chip view needs nothing from the engine but explodeLut().
import type { Bit, BitId, Logic, YosysModule } from '../../shared/types.ts'

const not = (a: Logic): Logic => (a === 'x' ? 'x' : a ? 0 : 1)
const and = (a: Logic, b: Logic): Logic => (a === 0 || b === 0 ? 0 : a === 1 && b === 1 ? 1 : 'x')
const or = (a: Logic, b: Logic): Logic => (a === 1 || b === 1 ? 1 : a === 0 && b === 0 ? 0 : 'x')
const xor = (a: Logic, b: Logic): Logic => (a === 'x' || b === 'x' ? 'x' : a === b ? 0 : 1)
const mux = (a: Logic, b: Logic, s: Logic): Logic => (s === 0 ? a : s === 1 ? b : a === b ? a : 'x')

/** Settle a combinational module with the given input-port values (1-bit ports, by name). */
export function evalCombinational(mod: YosysModule, inputs: Record<string, Logic>): Map<BitId, Logic> {
  const v = new Map<BitId, Logic>()
  const get = (b: Bit | undefined): Logic =>
    b === '0' ? 0 : b === '1' ? 1 : typeof b === 'number' ? (v.get(b) ?? 'x') : 'x'
  for (const [name, p] of Object.entries(mod.ports))
    if (p.direction !== 'output')
      p.bits.forEach((b) => typeof b === 'number' && v.set(b, inputs[name] ?? 'x'))

  const cells = Object.values(mod.cells)
  for (let iter = 0; iter < 200; iter++) {
    let changed = false
    for (const c of cells) {
      const pin = (n: string) => get(c.connections[n]?.[0])
      let y: Logic
      switch (c.type) {
        case '$_BUF_':
          y = pin('A')
          break
        case '$_NOT_':
          y = not(pin('A'))
          break
        case '$_AND_':
          y = and(pin('A'), pin('B'))
          break
        case '$_OR_':
          y = or(pin('A'), pin('B'))
          break
        case '$_XOR_':
          y = xor(pin('A'), pin('B'))
          break
        case '$_XNOR_':
          y = not(xor(pin('A'), pin('B')))
          break
        case '$_MUX_':
          y = mux(pin('A'), pin('B'), pin('S'))
          break
        default:
          continue // a LUT has no flip-flops
      }
      const out = c.connections.Y?.[0]
      if (typeof out === 'number' && v.get(out) !== y) {
        v.set(out, y)
        changed = true
      }
    }
    if (!changed) break
  }
  return v
}
