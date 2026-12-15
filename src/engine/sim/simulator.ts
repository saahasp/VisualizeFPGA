// Gate-level simulator over a flattened Yosys netlist. See SPEC.md "Simulation semantics".
// Lowers the netlist onto the shared event-driven kernel (kernel.ts).
import type { CreateSimulatorFn, YosysCell } from '../../shared/types.ts'
import { isAllowedCell } from '../../shared/yosys.ts'
import {
  and,
  C0,
  KernelSimulator,
  mux,
  NetSpace,
  not,
  or,
  V0,
  V1,
  xor,
  type CombNode,
  type FlipFlopSpec,
  type V,
} from './kernel.ts'

/** Two-input gates. XNOR (Phase 6, direct mapping of `~^`) = NOT(XOR), so x in -> x out. */
const GATE2: Record<'$_AND_' | '$_OR_' | '$_XOR_' | '$_XNOR_', (a: V, b: V) => V> = {
  $_AND_: and,
  $_OR_: or,
  $_XOR_: xor,
  $_XNOR_: (a, b) => not(xor(a, b)),
}

export const createSimulator: CreateSimulatorFn = (netlist, top) => {
  const mod = netlist.modules?.[top]
  if (!mod) throw new Error(`Module "${top}" not found in netlist`)
  const space = new NetSpace()
  // Allocate slots in a stable order: ports, named nets, then cell pins.
  for (const port of Object.values(mod.ports)) port.bits.forEach((b) => space.slot(b))
  for (const nn of Object.values(mod.netnames)) nn.bits.forEach((b) => space.slot(b))
  const cells = Object.entries(mod.cells)
  for (const [name, cell] of cells) {
    if (!isAllowedCell(cell.type)) {
      throw new Error(`Unsupported cell type ${cell.type} (cell "${name}"); cannot simulate`)
    }
    for (const bits of Object.values(cell.connections)) bits.forEach((b) => space.slot(b))
  }

  // Power-up values from `init` attributes on netnames (binary string, MSB first).
  const init = new Map<number, V>()
  for (const nn of Object.values(mod.netnames)) {
    const str = nn.attributes?.init
    if (typeof str !== 'string') continue
    nn.bits.forEach((b, i) => {
      const ch = str[str.length - 1 - i]
      if (typeof b === 'number' && (ch === '0' || ch === '1')) init.set(space.slot(b), ch === '1' ? V1 : V0)
    })
  }

  const comb: CombNode[] = []
  const ffs: FlipFlopSpec[] = []
  for (const [name, cell] of cells) {
    const p = (pin: string) => {
      const bits = (cell as YosysCell).connections[pin]
      if (!bits || bits.length !== 1) {
        throw new Error(`Cell "${name}" (${cell.type}): pin ${pin} must be exactly 1 bit`)
      }
      return space.slot(bits[0])
    }
    switch (cell.type) {
      case '$_DFF_P_':
      case '$_DFF_PP0_':
      case '$_DFF_PP1_': {
        const q = p('Q')
        ffs.push({
          c: p('C'),
          d: p('D'),
          q,
          srAsync: cell.type === '$_DFF_P_' ? C0 : p('R'),
          rv: cell.type === '$_DFF_PP1_' ? V1 : V0,
          init: init.get(q) ?? V0,
        })
        break
      }
      case '$_BUF_':
      case '$_NOT_': {
        const a = p('A')
        const fn = cell.type === '$_BUF_' ? (v: Uint8Array) => v[a] as V : (v: Uint8Array) => not(v[a] as V)
        comb.push({ ins: [a], out: p('Y'), fn, through: a })
        break
      }
      case '$_AND_':
      case '$_OR_':
      case '$_XOR_':
      case '$_XNOR_': {
        const [a, b] = [p('A'), p('B')]
        const op = GATE2[cell.type]
        comb.push({ ins: [a, b], out: p('Y'), fn: (v) => op(v[a] as V, v[b] as V) })
        break
      }
      case '$_MUX_': {
        const [a, b, s] = [p('A'), p('B'), p('S')]
        comb.push({ ins: [a, b, s], out: p('Y'), fn: (v) => mux(v[a] as V, v[b] as V, v[s] as V) })
        break
      }
    }
  }

  const ports = Object.entries(mod.ports).map(([name, port]) => ({
    name,
    direction: port.direction,
    slots: port.bits.map((b) => space.slot(b)),
  }))
  return new KernelSimulator(top, space, comb, ffs, ports)
}
