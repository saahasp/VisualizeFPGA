import { describe, expect, it } from 'vitest'
import { bitsToNumber, bitsToString, toggleBit } from './logic.ts'

describe('bit helpers', () => {
  it('formats LSB-first arrays MSB-first', () => {
    expect(bitsToString([1, 0, 1, 1])).toBe('1101')
    expect(bitsToString([0, 'x'])).toBe('x0')
  })
  it('converts to numbers', () => {
    expect(bitsToNumber([1, 0, 1, 1])).toBe(13)
    expect(bitsToNumber([1, 'x'])).toBeNull()
  })
  it('toggles one bit', () => {
    expect(toggleBit([0, 1, 'x'], 0)).toEqual([1, 1, 'x'])
    expect(toggleBit([0, 1, 'x'], 2)).toEqual([0, 1, 1])
  })
})
