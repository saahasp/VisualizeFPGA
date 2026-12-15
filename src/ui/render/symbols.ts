// Geometry of every node kind: size + pin positions in node-local coordinates.
// Used both to build the ELK graph (FIXED_POS ports) and to draw symbols, so pins always line up.
import type { AllowedCellType } from '../../shared/types.ts'

export type PinSide = 'WEST' | 'EAST' | 'SOUTH' | 'NORTH'

export interface PinGeom {
  x: number
  y: number
  side: PinSide
}

export interface SymbolGeom {
  width: number
  height: number
  pins: Record<string, PinGeom>
}

const w = (y: number): PinGeom => ({ x: 0, y, side: 'WEST' })
const e = (x: number, y: number): PinGeom => ({ x, y, side: 'EAST' })
const s = (x: number, y: number): PinGeom => ({ x, y, side: 'SOUTH' })

const GATE2: SymbolGeom = { width: 44, height: 30, pins: { A: w(8), B: w(22), Y: e(44, 15) } }
const GATE1: SymbolGeom = { width: 34, height: 20, pins: { A: w(10), Y: e(34, 10) } }
const DFF: SymbolGeom = { width: 44, height: 50, pins: { D: w(14), C: w(36), Q: e(44, 14) } }

export const CELL_SYMBOLS: Record<AllowedCellType, SymbolGeom> = {
  $_BUF_: GATE1,
  $_NOT_: GATE1,
  $_AND_: GATE2,
  $_OR_: GATE2,
  $_XOR_: GATE2,
  $_XNOR_: GATE2,
  $_MUX_: { width: 32, height: 52, pins: { A: w(14), B: w(38), S: s(16, 52), Y: e(32, 26) } },
  $_DFF_P_: DFF,
  $_DFF_PP0_: { ...DFF, pins: { ...DFF.pins, R: s(22, 50) } },
  $_DFF_PP1_: { ...DFF, pins: { ...DFF.pins, R: s(22, 50) } },
}

/** Height of one bit row in a top-level port node. */
export const PORT_ROW = 22
export const CONST_SIZE = 18

/** Rough text width (monospace 11px) used to size port nodes before layout. */
export function textWidth(text: string): number {
  return Math.ceil(text.length * 6.8)
}

export function portBitLabel(port: string, width: number, bit: number): string {
  return width === 1 ? port : `${port}[${bit}]`
}

export function portNodeWidth(port: string, width: number): number {
  return textWidth(portBitLabel(port, width, width - 1)) + 34
}
