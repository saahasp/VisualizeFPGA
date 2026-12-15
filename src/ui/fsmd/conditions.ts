// Readable labels for FSM status/control signals and transition conditions.
import type { Bit, FsmInfo, FsmSignal, YosysModule } from '../../shared/types.ts'

const CMP_OPS: Record<string, string> = {
  $eq: '==',
  $eqx: '===',
  $ne: '!=',
  $nex: '!==',
  $lt: '<',
  $le: '<=',
  $gt: '>',
  $ge: '>=',
}
const BIN_OPS: Record<string, string> = {
  $and: '&',
  $or: '|',
  $xor: '^',
  $logic_and: '&&',
  $logic_or: '||',
  $add: '+',
  $sub: '-',
}
const UN_OPS: Record<string, string> = {
  $not: '~',
  $logic_not: '!',
  $reduce_or: '|',
  $reduce_and: '&',
  $reduce_bool: '',
}

/** Name of a bit vector if it is exactly a user-named wire (or one bit of it), else null. */
export function vectorName(mod: YosysModule<string>, bits: readonly Bit[]): string | null {
  if (bits.length === 1 && (bits[0] === '0' || bits[0] === '1')) return bits[0]
  if (bits.every((b) => b === '0' || b === '1')) return `${bits.length}'b${[...bits].reverse().join('')}`
  let best: string | null = null
  for (const [name, n] of Object.entries(mod.netnames)) {
    if (n.hide_name) continue
    if (n.bits.length === bits.length && n.bits.every((b, i) => b === bits[i])) return name
    if (bits.length === 1) {
      const i = n.bits.indexOf(bits[0])
      if (i >= 0) best ??= `${name}[${i}]`
    }
  }
  return best
}

/**
 * Display label for an FSM signal. Ports and named wires keep their label; internal status signals are
 * shown as the expression that drives them when it is readable ("a == b"), internal control signals by
 * what they select ("mux sel @ line 26"). Falls back to parseFsms' label.
 */
export function signalLabel(sig: FsmSignal, mod: YosysModule<string>, direction: 'in' | 'out'): string {
  if (sig.kind !== 'internal' || !sig.net) return sig.label
  const bit = mod.netnames[sig.net]?.bits[sig.index]
  if (bit === undefined) return sig.label
  const line = (src?: string) => /:(\d+)\./.exec(src ?? '')?.[1]
  if (direction === 'in') {
    const driver = Object.values(mod.cells).find((c) =>
      Object.entries(c.connections).some(
        ([p, bits]) => c.port_directions[p] === 'output' && bits.includes(bit),
      ),
    )
    if (driver) {
      const a = driver.connections.A && vectorName(mod, driver.connections.A)
      const b = driver.connections.B && vectorName(mod, driver.connections.B)
      const op = CMP_OPS[driver.type] ?? BIN_OPS[driver.type]
      if (op && a && b) return `${a} ${op} ${b}`
      const un = UN_OPS[driver.type]
      if (un !== undefined && a) return `${un}${a}`
    }
    return sig.label
  }
  // Control output: describe the first cell it feeds.
  for (const c of Object.values(mod.cells)) {
    if (c.type === '$fsm') continue
    for (const [p, bits] of Object.entries(c.connections)) {
      if (c.port_directions[p] === 'output' || !bits.includes(bit)) continue
      const kind = c.type === '$mux' || c.type === '$pmux' ? 'mux' : c.type.replace(/^\$/, '')
      const l = line(c.attributes.src)
      return `${kind} ${p === 'S' ? 'sel' : p}${l ? ` @ line ${l}` : ''}`
    }
  }
  return sig.label
}

/** Labels for every status input of an FSM, in FsmInfo.inputs order. */
export const inputLabels = (fsm: FsmInfo, mod: YosysModule<string>) =>
  fsm.inputs.map((s) => signalLabel(s, mod, 'in'))
export const outputLabels = (fsm: FsmInfo, mod: YosysModule<string>) =>
  fsm.outputs.map((s) => signalLabel(s, mod, 'out'))

/** "start & !rst"; '-' bits omitted; "always" when every bit is don't-care. */
export function conditionLabel(when: readonly ('0' | '1' | '-')[], labels: readonly string[]): string {
  const terms: string[] = []
  when.forEach((w, i) => {
    if (w === '-') return
    const l = labels[i] ?? `in${i}`
    const neg = /\s/.test(l) ? `!(${l})` : `!${l}`
    terms.push(w === '1' ? l : neg)
  })
  return terms.length ? terms.join(' & ') : 'always'
}

/** Several conditions on one arc: one per line; "always" wins. */
export function mergeConditions(conds: readonly string[]): string[] {
  const uniq = [...new Set(conds)]
  return uniq.includes('always') ? ['always'] : uniq
}

/** The status input that is the design's reset (a port named rst/reset/…), or -1. */
export function resetInputIndex(fsm: FsmInfo): number {
  return fsm.inputs.findIndex((s) => s.kind === 'port' && /^(n?rst|reset)(_n)?$/i.test(s.label))
}
