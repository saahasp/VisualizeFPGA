import type { Logic } from '../../shared/types.ts'

/** MSB-first string of an LSB-first bit array, e.g. [1,0,1,1] -> "1101". */
export function bitsToString(bits: readonly Logic[]): string {
  return bits
    .map((b) => (b === 'x' ? 'x' : String(b)))
    .reverse()
    .join('')
}

/** Unsigned value of an LSB-first bit array, or null if any bit is x. */
export function bitsToNumber(bits: readonly Logic[]): number | null {
  let n = 0
  for (let i = 0; i < bits.length; i++) {
    if (bits[i] === 'x') return null
    if (bits[i] === 1) n += 2 ** i
  }
  return n
}

/** Copy of `bits` with bit `i` flipped (x -> 1). */
export function toggleBit(bits: readonly Logic[], i: number): Logic[] {
  return bits.map((b, j) => (j === i ? (b === 1 ? 0 : 1) : b))
}
