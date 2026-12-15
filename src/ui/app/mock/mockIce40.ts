// MOCK place-and-route + iCE40 simulator — stand-ins for src/engine/pnr and createIce40Simulator until
// Engineer A lands them. Delete this folder afterwards (see ../engine.ts).
//
// placeAndRoute: returns the pre-placed fixture for an unmodified bundled example, ok:false otherwise.
// createIce40Simulator: runs the real gate-level simulator on the example's gate netlist and mirrors its
// values onto placed nets with the same user-visible name ("count[1]$SB_IO_OUT" -> count[1]).
// Everything else reads 'x' (except the packer's constant nets).
import { EXAMPLES } from '../../../shared/examples.ts'
import type {
  BitId,
  CreateIce40SimulatorFn,
  Logic,
  PlaceAndRouteFn,
  PlacedDesign,
  Simulator,
  YosysNetlist,
} from '../../../shared/types.ts'
import { createSimulator } from '../../../engine/sim/index.ts'

const norm = (s: string) => s.replace(/\r\n/g, '\n').trim()

export const mockPlaceAndRoute: PlaceAndRouteFn = async (source, top) => {
  await new Promise((r) => setTimeout(r, 400)) // let the busy state show
  const ex = EXAMPLES.find((e) => norm(e.source) === norm(source) && (!top || top === e.name))
  if (ex) return { ok: true, design: ex.placed, log: `[mock] using fixture ice40/${ex.name}.placed.json` }
  const message =
    'Mock place & route: only the unmodified bundled examples can be placed until the iCE40 engine lands'
  return { ok: false, errors: [{ message }], log: message }
}

export const setMockPnrProgress = (_cb: ((done: number, total: number) => void) | undefined): void => {}

/** "count[1]$SB_IO_OUT" -> { name: 'count', bit: 1 }; "rst$SB_IO_IN" -> { name: 'rst', bit: 0 }. */
export function userSignal(placedName: string): { name: string; bit: number } {
  const base = placedName.split('$')[0]
  const m = /^(.*)\[(\d+)\]$/.exec(base)
  return m ? { name: m[1], bit: Number(m[2]) } : { name: base, bit: 0 }
}

/** placed BitId -> gate-level BitId, for nets whose user-visible name exists in the gate netlist. */
export function mirrorMap(design: PlacedDesign, gate: YosysNetlist, gateTop: string): Map<BitId, BitId> {
  const gmod = gate.modules[gateTop]
  const out = new Map<BitId, BitId>()
  const lookup = (name: string, bit: number) => {
    const n = gmod.netnames[name]
    const b = n && !n.hide_name ? n.bits[bit] : undefined
    return typeof b === 'number' ? b : undefined
  }
  for (const net of design.nets) {
    if (net.hide_name) continue
    const { name, bit } = userSignal(net.name)
    const g = lookup(name, bit)
    if (g !== undefined) out.set(net.bit, g)
  }
  // Package-pin nets of the top-level ports.
  for (const [name, p] of Object.entries(design.netlist.modules.top.ports))
    p.bits.forEach((b, i) => {
      const g = gmod.ports[name]?.bits[i]
      if (typeof b === 'number' && typeof g === 'number') out.set(b, g)
    })
  return out
}

export const createMockIce40Simulator: CreateIce40SimulatorFn = (design): Simulator => {
  const ex = EXAMPLES.find((e) => e.name === design.top)
  if (!ex) throw new Error(`Mock iCE40 simulator: no gate-level netlist for "${design.top}"`)
  const gate = createSimulator(ex.fixture, ex.name)
  const map = mirrorMap(design, ex.fixture, ex.name)
  const constants = new Map<BitId, Logic>()
  for (const n of design.nets) {
    if (n.name === '$PACKER_GND_NET') constants.set(n.bit, 0)
    if (n.name === '$PACKER_VCC_NET') constants.set(n.bit, 1)
  }

  return {
    top: design.top,
    get ports() {
      return gate.ports
    },
    get cycle() {
      return gate.cycle
    },
    setInput: (name, value) => gate.setInput(name, value),
    step: () => gate.step(),
    reset: () => gate.reset(),
    getWireValues() {
      const g = gate.getWireValues()
      const out = new Map<BitId, Logic>(constants)
      for (const net of design.nets) {
        if (out.has(net.bit)) continue
        const gb = map.get(net.bit)
        out.set(net.bit, gb === undefined ? 'x' : (g.get(gb) ?? 'x'))
      }
      return out
    },
    getPortValues: () => gate.getPortValues(),
    getOutputs: () => gate.getOutputs(),
  }
}
