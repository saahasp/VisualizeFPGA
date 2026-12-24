// World-space geometry of the board, the chip package, the HX1K tile grid, the cell slots inside each tile,
// and the routed nets. Pure: no React, so it is unit-tested against every placed fixture.
import { ICE40_GRID, LCS_PER_TILE, tileKind, type TileKind } from '../../shared/ice40.ts'
import type { Bit, PlacedCell, PlacedDesign, PortDirection } from '../../shared/types.ts'
import type { Rect } from '../render/index.ts'

/** Tile edge length in world units. */
export const T = 240

const GRID_W = ICE40_GRID.width * T
const GRID_H = ICE40_GRID.height * T

/** The stylized board (USB plug sticks out to the left of x = 0). */
export const BOARD: Rect = { x: 0, y: 0, width: 26000, height: 7600 }
export const USB_PLUG: Rect = { x: -3800, y: 1900, width: 3900, height: 3800 }
/** TQ144 package outline (square), and the tile grid centered inside it. */
export const PACKAGE: Rect = { x: 10600, y: 1100, width: 5400, height: 5400 }
export const GRID: Rect = {
  x: PACKAGE.x + (PACKAGE.width - GRID_W) / 2,
  y: PACKAGE.y + (PACKAGE.height - GRID_H) / 2,
  width: GRID_W,
  height: GRID_H,
}
/** Everything (board + plug), for "fit". */
export const WORLD: Rect = {
  x: USB_PLUG.x,
  y: BOARD.y,
  width: BOARD.width - USB_PLUG.x,
  height: BOARD.height,
}

export const tileKey = (x: number, y: number) => `${x},${y}`

/** Tile (x, y) in nextpnr coordinates (origin bottom-left) -> world rect (y grows downwards). */
export function tileRect(x: number, y: number): Rect {
  return { x: GRID.x + x * T, y: GRID.y + (ICE40_GRID.height - 1 - y) * T, width: T, height: T }
}

export const tileCenter = (x: number, y: number) => {
  const r = tileRect(x, y)
  return { x: r.x + T / 2, y: r.y + T / 2 }
}

/** Logic-cell slot size and the local layout of its parts (see ChipView's LogicCellSlot). */
export const LC_SLOT = { width: 112, height: 52 } as const
export const LC_PARTS = {
  lut: { x: 12, y: 12, width: 44, height: 28 },
  carry: { x: 60, y: 28, width: 14, height: 12 },
  dff: { x: 78, y: 12, width: 26, height: 28 },
  /** y of the four LUT input pins (I0..I3), drawn at x = 6. */
  inputY: [16, 22, 28, 34],
  /** LUT output line (LUT -> DFF D, or straight to O when the DFF is bypassed). */
  lutOutY: 19,
  out: { x: 108, y: 26 },
  /** Bottom-row control pins. */
  pins: { CIN: 62, COUT: 72, CLK: 82, CEN: 91, SR: 100 },
  pinY: 47,
} as const
const TILE_HEADER = 22

/** Slot rect inside its tile: lc0..lc3 left column, lc4..lc7 right; io0 | io1 side by side; gb below. */
export function slotRect(x: number, y: number, slot: string): Rect {
  const t = tileRect(x, y)
  const lc = /^lc(\d)$/.exec(slot)
  if (lc) {
    const i = Number(lc[1])
    if (i >= LCS_PER_TILE) throw new Error(`bad slot ${slot}`)
    const col = Math.floor(i / 4)
    const row = i % 4
    return {
      x: t.x + 6 + col * (LC_SLOT.width + 4),
      y: t.y + TILE_HEADER + row * (LC_SLOT.height + 2),
      ...LC_SLOT,
    }
  }
  const io = /^io(\d)$/.exec(slot)
  if (io) return { x: t.x + 6 + Number(io[1]) * 116, y: t.y + TILE_HEADER, width: 112, height: 150 }
  if (slot === 'gb') return { x: t.x + 6, y: t.y + TILE_HEADER + 156, width: 228, height: 54 }
  throw new Error(`unknown slot ${slot}`)
}

export interface IoInfo {
  port: string
  bit: number
  direction: PortDirection
  /** "count[2]" for multi-bit ports, "rst" for 1-bit ones. */
  label: string
}

export interface SlotInfo {
  cell: PlacedCell
  tileKind: TileKind
  rect: Rect
  /** Set for SB_IO cells bound to a top-level port. */
  io?: IoInfo
}

export interface TileInfo {
  x: number
  y: number
  kind: TileKind
  rect: Rect
  cells: PlacedCell[]
  /** Placed cells the simulator can't model (design.unsimulated), by type, e.g. ['ICESTORM_RAM']. */
  unsimulated: string[]
}

export interface RoutePath {
  net: string
  bit: number
  /** Uses the global (clock) network. */
  global: boolean
  /** SVG path data in world units. */
  d: string
  /** Distinct tiles the net passes through. */
  tiles: string[]
}

export interface ChipModel {
  /** All 14x18 tiles. */
  tiles: TileInfo[]
  /** Tiles with at least one placed cell. */
  used: TileInfo[]
  slots: SlotInfo[]
  routes: RoutePath[]
  /** Package-pin label per used IO tile, for the chip-level overview. */
  ioLabels: { text: string; x: number; y: number; anchor: 'start' | 'end' | 'middle'; io: IoInfo }[]
}

/** SB_IO cells -> the top-level port bit on their PACKAGE_PIN. */
export function ioPortMap(design: PlacedDesign): Map<string, IoInfo> {
  const byBit = new Map<Bit, IoInfo>()
  for (const [port, p] of Object.entries(design.netlist.modules.top.ports))
    p.bits.forEach((b, bit) =>
      byBit.set(b, {
        port,
        bit,
        direction: p.direction,
        label: p.bits.length > 1 ? `${port}[${bit}]` : port,
      }),
    )
  const out = new Map<string, IoInfo>()
  for (const c of design.cells) {
    if (c.type !== 'SB_IO') continue
    const pin = c.cell.connections.PACKAGE_PIN?.[0]
    const info = pin === undefined ? undefined : byBit.get(pin)
    if (info) out.set(c.name, info)
  }
  return out
}

const PIP_RE = /^(\d+)\.(\d+)\..+\.->\.(\d+)\.(\d+)\..+$/

/** Tile-level hops of one net, from its pips ("sx.sy.wire.->.dx.dy.wire"); deduped, same-tile hops dropped. */
export function routeHops(net: PlacedDesign['nets'][number]): { tiles: string[]; hops: [string, string][] } {
  const tiles: string[] = []
  const seenTiles = new Set<string>()
  const hops: [string, string][] = []
  const seenHops = new Set<string>()
  let prev: string | undefined
  for (const seg of net.routing) {
    const dst = tileKey(seg.x, seg.y)
    if (!seenTiles.has(dst)) {
      seenTiles.add(dst)
      tiles.push(dst)
    }
    let src: string | undefined
    const m = PIP_RE.exec(seg.pip)
    if (m) src = tileKey(Number(m[1]), Number(m[2]))
    else if (seg.pip) src = prev // unparseable pip: fall back to the previous segment's tile
    prev = dst
    if (!src || src === dst) continue
    if (!seenTiles.has(src)) {
      seenTiles.add(src)
      tiles.push(src)
    }
    const k = `${src}>${dst}`
    if (seenHops.has(k) || seenHops.has(`${dst}>${src}`)) continue
    seenHops.add(k)
    hops.push([src, dst])
  }
  return { tiles, hops }
}

const parseKey = (k: string) => k.split(',').map(Number) as [number, number]

export function buildChipModel(design: PlacedDesign): ChipModel {
  const tiles: TileInfo[] = []
  const byKey = new Map<string, TileInfo>()
  for (let y = 0; y < ICE40_GRID.height; y++)
    for (let x = 0; x < ICE40_GRID.width; x++) {
      const t: TileInfo = { x, y, kind: tileKind(x, y), rect: tileRect(x, y), cells: [], unsimulated: [] }
      tiles.push(t)
      byKey.set(tileKey(x, y), t)
    }

  const io = ioPortMap(design)
  const slots: SlotInfo[] = []
  for (const cell of design.cells) {
    const { x, y, slot } = cell.bel
    const t = byKey.get(tileKey(x, y))
    if (!t) throw new Error(`cell ${cell.name} placed off-grid at ${x},${y}`)
    t.cells.push(cell)
    slots.push({ cell, tileKind: t.kind, rect: slotRect(x, y, slot), io: io.get(cell.name) })
  }

  // A block RAM spans two RAM tiles: its BEL's tile and the one above.
  for (const c of design.unsimulated?.cells ?? []) {
    const { x, y } = c.bel
    for (const t of [byKey.get(tileKey(x, y)), byKey.get(tileKey(x, y + 1))]) {
      if (t && (t.kind === 'ram' || (t.x === x && t.y === y))) t.unsimulated.push(c.type)
    }
  }

  const routes: RoutePath[] = []
  design.nets.forEach((net, j) => {
    if (!net.routing.length) return
    const { tiles: through, hops } = routeHops(net)
    // Small deterministic per-net offset so parallel nets don't sit exactly on top of each other.
    const ox = (((j * 7) % 11) - 5) * 13
    const oy = (((j * 5) % 11) - 5) * 13
    const pt = (k: string) => {
      const c = tileCenter(...parseKey(k))
      return { x: c.x + ox, y: c.y + oy }
    }
    let d = ''
    for (const [a, b] of hops) {
      const p = pt(a)
      const q = pt(b)
      d += `M${p.x},${p.y}L${q.x},${p.y}L${q.x},${q.y}` // Manhattan, like the real routing fabric
    }
    if (!d) {
      // Net stays inside one tile: a small ring marks it.
      const c = pt(through[0])
      d = `M${c.x - 9},${c.y}a9,9 0 1,0 18,0a9,9 0 1,0 -18,0`
    }
    const global = net.routing.some((s) => s.wire.startsWith('glb_netwk'))
    routes.push({ net: net.name, bit: net.bit, global, d, tiles: through })
  })

  const ioLabels: ChipModel['ioLabels'] = []
  for (const s of slots) {
    if (!s.io) continue
    const { x, y } = s.cell.bel
    const r = tileRect(x, y)
    const name = s.io.label
    const gap = 60
    if (x === 0) ioLabels.push({ text: name, x: r.x - gap, y: r.y + T / 2 + 30, anchor: 'end', io: s.io })
    else if (x === ICE40_GRID.width - 1)
      ioLabels.push({ text: name, x: r.x + T + gap, y: r.y + T / 2 + 30, anchor: 'start', io: s.io })
    else if (y === 0)
      ioLabels.push({ text: name, x: r.x + T / 2, y: r.y + T + gap + 60, anchor: 'middle', io: s.io })
    else ioLabels.push({ text: name, x: r.x + T / 2, y: r.y - gap, anchor: 'middle', io: s.io })
  }
  // Two IOs in one tile share a side: stack their labels.
  const seen = new Map<string, number>()
  for (const l of ioLabels) {
    const k = `${Math.round(l.x)},${Math.round(l.y)}`
    const n = seen.get(k) ?? 0
    seen.set(k, n + 1)
    l.y += (l.y < GRID.y ? -1 : 1) * n * 130 // above the grid: stack upwards
  }

  return { tiles, used: tiles.filter((t) => t.cells.length > 0), slots, routes, ioLabels }
}
