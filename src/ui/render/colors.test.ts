import { describe, expect, it } from 'vitest'
import type { BitId, Logic } from '../../shared/types.ts'
import { bitValue, valueColor, WIRE_COLORS, wireColor } from './colors.ts'

describe('value -> color', () => {
  const values = new Map<BitId, Logic>([
    [2, 1],
    [3, 0],
    [4, 'x'],
  ])

  it('maps logic values to colors', () => {
    expect(valueColor(1)).toBe(WIRE_COLORS[1])
    expect(valueColor(0)).toBe(WIRE_COLORS[0])
    expect(valueColor('x')).toBe(WIRE_COLORS.x)
    expect(new Set([valueColor(0), valueColor(1), valueColor('x')]).size).toBe(3)
  })

  it('reads nets, constants and missing ids', () => {
    expect(bitValue(values, 2)).toBe(1)
    expect(bitValue(values, 3)).toBe(0)
    expect(bitValue(values, 4)).toBe('x')
    expect(bitValue(values, 99)).toBe('x')
    expect(bitValue(values, '0')).toBe(0)
    expect(bitValue(values, '1')).toBe(1)
    expect(bitValue(values, 'z')).toBe('x')
    expect(wireColor(values, 99)).toBe(WIRE_COLORS.x)
    expect(wireColor(values, '1')).toBe(WIRE_COLORS[1])
  })
})
