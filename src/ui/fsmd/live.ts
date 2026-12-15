// Live values for the word-level diagram: analysis-netlist bits are mapped to gate-level bits through
// nets of the same user-visible name (ports and named wires such as a, b).
import type { Bit, BitId, Logic, YosysModule } from '../../shared/types.ts'

export type BitMap = ReadonlyMap<BitId, BitId>

export function gateBitMap(analysisMod: YosysModule<string>, gateMod: YosysModule | undefined): BitMap {
  const out = new Map<BitId, BitId>()
  if (!gateMod) return out
  for (const [name, n] of Object.entries(analysisMod.netnames)) {
    if (n.hide_name) continue
    const g = gateMod.netnames[name]
    if (!g || g.bits.length !== n.bits.length) continue
    n.bits.forEach((b, i) => {
      const gb = g.bits[i]
      if (typeof b === 'number' && typeof gb === 'number' && !out.has(b)) out.set(b, gb)
    })
  }
  return out
}

/** LSB-first values of analysis bits, or null when any bit has no gate-level counterpart. */
export function wordValue(
  bits: readonly Bit[],
  map: BitMap,
  values: ReadonlyMap<BitId, Logic>,
): Logic[] | null {
  const out: Logic[] = []
  for (const b of bits) {
    if (b === '0' || b === '1') out.push(Number(b) as 0 | 1)
    else if (typeof b !== 'number') out.push('x')
    else {
      const g = map.get(b)
      if (g === undefined) return null
      out.push(values.get(g) ?? 'x')
    }
  }
  return out
}

/** "12" (decimal) or "x" if any bit is unknown. */
export function formatWord(v: readonly Logic[]): string {
  if (v.some((b) => b === 'x')) return 'x'
  return String(v.reduce<number>((n, b, i) => n + (b === 1 ? 2 ** i : 0), 0))
}
