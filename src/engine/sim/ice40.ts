// Simulator over a placed iCE40 netlist (nextpnr --write): ICESTORM_LC, SB_IO, SB_GB.
// Lowered onto the shared kernel, so reset/step/x semantics match the gate-level simulator exactly.
// Cell behaviour follows Yosys's ice40/cells_sim.v models (see SPEC.md "Phase 3a").
import { isIce40Cell } from '../../shared/ice40.ts'
import type { CreateIce40SimulatorFn, Ice40CellType, YosysCell, YosysModule } from '../../shared/types.ts'
import {
  C0,
  C1,
  CX,
  KernelSimulator,
  NetSpace,
  V0,
  V1,
  VX,
  type CombNode,
  type FlipFlopSpec,
  type V,
} from './kernel.ts'

/**
 * Evaluate a truth table (bit i = output for input index i, input k = bit k of the index), exact under
 * 'x': enumerate every value of the unknown inputs; the result is known only if all agree.
 */
export function evalTable(table: number, ins: readonly V[]): V {
  let idx = 0
  let xmask = 0
  ins.forEach((v, k) => {
    if (v === VX) xmask |= 1 << k
    else if (v === V1) idx |= 1 << k
  })
  if (xmask === 0) return ((table >>> idx) & 1) as V
  let result = -1
  // Iterate over all submasks of xmask (including xmask itself and 0).
  for (let sub = xmask; ; sub = (sub - 1) & xmask) {
    const b = (table >>> (idx | sub)) & 1
    if (result < 0) result = b
    else if (b !== result) return VX
    if (sub === 0) break
  }
  return result as V
}

/** Carry = majority(I1, I2, CI): true for indices 3, 5, 6, 7 of (I1 + 2·I2 + 4·CI). */
const MAJ3 = 0b11101000

const bitParam = (cell: YosysCell<Ice40CellType>, name: string) =>
  (cell.parameters[name] ?? '0').endsWith('1')

/** Index of the only input the LUT depends on (among `live` inputs), or -1. Unconnected inputs read 0. */
function singleDependency(table: number, live: boolean[]): number {
  const deps: number[] = []
  for (let k = 0; k < 4; k++) {
    if (!live[k]) continue
    for (let idx = 0; idx < 16; idx++) {
      // Only consider assignments where non-live inputs are 0.
      if (live.some((l, j) => !l && (idx >> j) & 1)) continue
      if (((table >>> idx) & 1) !== ((table >>> (idx ^ (1 << k))) & 1)) {
        deps.push(k)
        break
      }
    }
  }
  return deps.length === 1 ? deps[0] : -1
}

/** Declaration order of the user's ports, recovered from `src` positions on the SB_IO nets. */
function portOrder(mod: YosysModule<Ice40CellType>): string[] {
  const pos = new Map<string, number>()
  for (const [nn, n] of Object.entries(mod.netnames)) {
    const m = /^(.*?)(?:\[\d+\])?\$SB_IO_(?:IN|OUT)$/.exec(nn)
    const src = /^[^:|]*:(\d+)\.(\d+)/.exec(n.attributes?.src ?? '')
    if (!m || !src || !(m[1] in mod.ports)) continue
    const key = Number(src[1]) * 1e6 + Number(src[2])
    pos.set(m[1], Math.min(pos.get(m[1]) ?? Infinity, key))
  }
  const names = Object.keys(mod.ports)
  return names
    .map((name, i) => ({ name, key: pos.get(name) ?? Infinity, i }))
    .sort((a, b) => a.key - b.key || a.i - b.i)
    .map((p) => p.name)
}

export const createIce40Simulator: CreateIce40SimulatorFn = (design) => {
  if (design.unsimulated) throw new Error(design.unsimulated.error.message)
  const mod = design.netlist.modules?.top
  if (!mod) throw new Error('placed netlist has no module "top"')
  const space = new NetSpace()
  for (const port of Object.values(mod.ports)) port.bits.forEach((b) => space.slot(b))
  for (const nn of Object.values(mod.netnames)) nn.bits.forEach((b) => space.slot(b))
  const cells = Object.entries(mod.cells)
  for (const [name, cell] of cells) {
    if (!isIce40Cell(cell.type)) throw new Error(`Unsupported placed cell type ${cell.type} ("${name}")`)
    for (const bits of Object.values(cell.connections)) bits.forEach((b) => space.slot(b))
  }

  const comb: CombNode[] = []
  const ffs: FlipFlopSpec[] = []
  const buf = (from: number, to: number) =>
    comb.push({ ins: [from], out: to, fn: (v) => v[from] as V, through: from })

  for (const [name, cell] of cells) {
    /** Slot of a 1-bit pin, or `dflt` if unconnected. */
    const pin = (p: string, dflt: number): number => {
      const bits = cell.connections[p] ?? []
      if (bits.length === 0) return dflt
      if (bits.length !== 1) throw new Error(`Cell "${name}" (${cell.type}): pin ${p} must be 1 bit`)
      return space.slot(bits[0])
    }
    const connected = (p: string) => (cell.connections[p] ?? []).length > 0

    switch (cell.type) {
      case 'SB_GB':
        if (connected('GLOBAL_BUFFER_OUTPUT')) {
          buf(pin('USER_SIGNAL_TO_GLOBAL_BUFFER', CX), pin('GLOBAL_BUFFER_OUTPUT', CX))
        }
        break

      case 'SB_IO': {
        const pt = parseInt(cell.parameters.PIN_TYPE ?? '0', 2)
        const pad = pin('PACKAGE_PIN', CX)
        if (connected('D_IN_1')) throw new Error(`SB_IO "${name}": DDR input (D_IN_1) is not supported`)
        if (connected('D_IN_0')) {
          if ((pt & 3) !== 1) throw new Error(`SB_IO "${name}": only simple inputs are supported (PIN_TYPE)`)
          buf(pad, pin('D_IN_0', CX))
        }
        const outMode = (pt >> 2) & 15
        if (outMode === 0b0110) {
          buf(pin('D_OUT_0', C0), pad)
        } else if (outMode === 0b1010) {
          const [d, oe] = [pin('D_OUT_0', C0), pin('OUTPUT_ENABLE', C0)]
          // Released pad = 'z', which reads as 'x'.
          comb.push({ ins: [d, oe], out: pad, fn: (v) => (v[oe] === V1 ? (v[d] as V) : VX) })
        } else if (outMode !== 0) {
          throw new Error(`SB_IO "${name}": unsupported output mode in PIN_TYPE`)
        }
        break
      }

      case 'ICESTORM_LC': {
        const init = cell.parameters.LUT_INIT ?? '0'
        if (!/^[01]+$/.test(init)) throw new Error(`Cell "${name}": bad LUT_INIT "${init}"`)
        const table = parseInt(init, 2)
        const ins = ['I0', 'I1', 'I2', 'I3'].map((p) => pin(p, C0)) // unconnected inputs read 0
        const [i0, i1, i2, i3] = ins
        const dffEnable = bitParam(cell, 'DFF_ENABLE')

        const lut = space.internal()
        const dep = singleDependency(
          table,
          ins.map((s) => s > CX),
        )
        comb.push({
          ins,
          out: lut,
          fn: (v) => evalTable(table, [v[i0] as V, v[i1] as V, v[i2] as V, v[i3] as V]),
          through: dep >= 0 ? ins[dep] : undefined,
        })
        if (connected('LO')) buf(lut, pin('LO', CX))

        if (bitParam(cell, 'CARRY_ENABLE') && connected('COUT')) {
          const ci = bitParam(cell, 'CIN_CONST') ? (bitParam(cell, 'CIN_SET') ? C1 : C0) : pin('CIN', C0)
          comb.push({
            ins: [i1, i2, ci],
            out: pin('COUT', CX),
            fn: (v) => evalTable(MAJ3, [v[i1] as V, v[i2] as V, v[ci] as V]),
          })
        }

        if (dffEnable) {
          const sr = pin('SR', C0)
          const async = bitParam(cell, 'ASYNC_SR')
          ffs.push({
            c: pin('CLK', C0),
            negClk: bitParam(cell, 'NEG_CLK'),
            d: lut,
            q: connected('O') ? pin('O', CX) : space.internal(),
            en: pin('CEN', C1), // unconnected CEN = enabled
            srSync: async ? C0 : sr,
            srAsync: async ? sr : C0,
            rv: bitParam(cell, 'SET_NORESET') ? V1 : V0,
            init: V0, // iCE40 flip-flops power up to 0
          })
        } else if (connected('O')) {
          buf(lut, pin('O', CX))
        }
        break
      }
    }
  }

  // Declaration order from the contract (PlacedDesign.portOrder); src positions only as a fallback.
  const order = design.portOrder?.length ? design.portOrder : portOrder(mod)
  const ports = order.map((name) => ({
    name,
    direction: mod.ports[name].direction,
    slots: mod.ports[name].bits.map((b) => space.slot(b)),
  }))
  return new KernelSimulator(design.top, space, comb, ffs, ports)
}
