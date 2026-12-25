import type { Bit, BitId, Logic } from '../../shared/types.ts'

/**
 * Logic-value colours as plain hex (they end up in SVG presentation attributes and inline styles of other
 * views). Keep them equal to the --sig-1 / --sig-0 / --sig-x tokens in src/index.css; CircuitView itself
 * colours wires and value badges through CSS classes that use those tokens directly.
 */
export const WIRE_COLORS = {
  1: '#3ee07a',
  0: '#4a6a58',
  x: '#ff5c6c',
} as const

/** Value of a connection bit: constants map directly ('z' -> 'x'); missing net ids read as 'x'. */
export function bitValue(values: ReadonlyMap<BitId, Logic>, bit: Bit): Logic {
  if (bit === '0') return 0
  if (bit === '1') return 1
  if (bit === 'x' || bit === 'z') return 'x'
  return values.get(bit) ?? 'x'
}

export function valueColor(v: Logic | undefined): string {
  if (v === 1) return WIRE_COLORS[1]
  if (v === 0) return WIRE_COLORS[0]
  return WIRE_COLORS.x
}

export function wireColor(values: ReadonlyMap<BitId, Logic>, bit: Bit): string {
  return valueColor(bitValue(values, bit))
}

export function logicText(v: Logic): string {
  return v === 'x' ? 'x' : String(v)
}
