// Parse nextpnr-ice40 `--write` JSON into a PlacedDesign. Owned by the lead; pure (no runtime imports
// besides ./ice40.ts) so the engine worker, tests and fixture script share one implementation.
import { ICE40_DEVICE, isIce40Cell, unsimulatedMessage } from './ice40.ts'
import { parseTimingReport } from './timing.ts'
import type {
  Bel,
  Ice40CellType,
  PlacedCell,
  PlacedDesign,
  PlacedNet,
  RouteSegment,
  UnsimulatedCells,
  YosysNetlist,
} from './types.ts'

const TILE_RE = /^X(\d+)\/Y(\d+)\/(.*)$/

export function parseBel(bel: string): Bel {
  const m = TILE_RE.exec(bel)
  if (!m) throw new Error(`bad NEXTPNR_BEL "${bel}"`)
  return { x: Number(m[1]), y: Number(m[2]), slot: m[3] }
}

/** ROUTING = "wire;pip;strength;" repeated. Wires/pips are "X<x>/Y<y>/<name>"; pip is '' at the source. */
export function parseRouting(routing: string | undefined): RouteSegment[] {
  const parts = (routing ?? '').trim().split(';')
  const out: RouteSegment[] = []
  for (let i = 0; i < parts.length; i += 3) {
    const wire = TILE_RE.exec(parts[i] ?? '')
    if (!wire) continue
    const pip = TILE_RE.exec(parts[i + 1] ?? '')
    out.push({ x: Number(wire[1]), y: Number(wire[2]), wire: wire[3], pip: pip ? pip[3] : '' })
  }
  return out
}

/**
 * Throws on missing placement (i.e. the input is not a placed HX1K netlist). Placed cells outside
 * ICE40_CELLS (e.g. block RAM) go to `unsimulated` instead of `cells`.
 * `portOrder`: declaration order, e.g. Object.keys(synthIce40Netlist.modules[top].ports). Without it, the
 * placed netlist's (arbitrary) order is used.
 * `report` (Phase 10): nextpnr's `--report` JSON (ICE40_REPORT_FILE), parsed into `timing`.
 */
export function parsePlacedDesign(
  raw: YosysNetlist<string>,
  top: string,
  portOrder?: string[],
  report?: unknown,
): PlacedDesign {
  const mod = raw.modules.top
  if (!mod) throw new Error('placed netlist has no module "top"')
  const cells: PlacedCell[] = []
  const unsimulated: UnsimulatedCells['cells'] = []
  for (const [name, cell] of Object.entries(mod.cells)) {
    const bel = cell.attributes.NEXTPNR_BEL
    if (!bel) throw new Error(`cell "${name}" is not placed`)
    if (!isIce40Cell(cell.type)) unsimulated.push({ name, type: cell.type, bel: parseBel(bel) })
    else cells.push({ name, type: cell.type, bel: parseBel(bel), cell: { ...cell, type: cell.type } })
  }
  const nets: PlacedNet[] = []
  for (const [name, n] of Object.entries(mod.netnames)) {
    const bit = n.bits[0]
    if (n.bits.length !== 1 || typeof bit !== 'number') continue // nextpnr writes one bit per net
    nets.push({ name, hide_name: n.hide_name, bit, routing: parseRouting(n.attributes.ROUTING) })
  }
  const design: PlacedDesign = {
    device: ICE40_DEVICE.name,
    top,
    netlist: raw as YosysNetlist<Ice40CellType>,
    cells,
    nets,
    utilization: {
      logicCells: cells.filter((c) => c.type === 'ICESTORM_LC').length,
      logicCellsTotal: ICE40_DEVICE.logicCells,
      io: cells.filter((c) => c.type === 'SB_IO').length,
    },
    portOrder: [
      ...(portOrder ?? []).filter((p) => p in mod.ports),
      ...Object.keys(mod.ports).filter((p) => !portOrder?.includes(p)),
    ],
  }
  if (unsimulated.length) {
    const message = unsimulatedMessage(unsimulated.map((c) => c.type))
    design.unsimulated = { error: { message, kind: 'unsupported-primitive' }, cells: unsimulated }
  }
  if (report !== undefined) design.timing = parseTimingReport(report, design.portOrder)
  return design
}
