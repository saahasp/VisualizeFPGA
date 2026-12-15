// Logic-cell helpers: pin values (with the iCE40 defaults for unconnected pins), LUT truth table and
// the rows selected by the current inputs.
import { lutBit } from '../../shared/ice40.ts'
import type { BitId, Logic, YosysCell } from '../../shared/types.ts'

export interface PinValue {
  value: Logic
  connected: boolean
  net?: BitId
}

/** Unconnected pins: data inputs read 0, CEN reads 1 (SPEC §Phase 3a). Outputs read x. */
const UNCONNECTED: Record<string, Logic> = { CEN: 1 }

export function pinValue(cell: YosysCell<string>, pin: string, values: ReadonlyMap<BitId, Logic>): PinValue {
  const b = cell.connections[pin]?.[0]
  if (b === undefined) {
    const isOut = cell.port_directions[pin] === 'output'
    return { value: isOut ? 'x' : (UNCONNECTED[pin] ?? 0), connected: false }
  }
  if (b === '0' || b === '1') return { value: b === '1' ? 1 : 0, connected: true }
  if (typeof b !== 'number') return { value: 'x', connected: true }
  return { value: values.get(b) ?? 'x', connected: true, net: b }
}

export const LUT_INPUTS = ['I0', 'I1', 'I2', 'I3'] as const

export interface TruthRow {
  index: number
  /** [I0, I1, I2, I3] */
  inputs: [0 | 1, 0 | 1, 0 | 1, 0 | 1]
  out: 0 | 1
}

export function truthTable(init: string): TruthRow[] {
  return Array.from({ length: 16 }, (_, index) => {
    const inputs = [index & 1, (index >> 1) & 1, (index >> 2) & 1, (index >> 3) & 1] as TruthRow['inputs']
    return { index, inputs, out: lutBit(init, ...inputs) }
  })
}

/** Rows consistent with the current inputs [I0..I3]: one row when all are known, more when some are x. */
export function lutRows(inputs: readonly Logic[]): number[] {
  let rows = [0]
  for (let i = 0; i < 4; i++) {
    const v = inputs[i]
    const bit = 1 << i
    rows = v === 'x' ? rows.flatMap((r) => [r, r | bit]) : v === 1 ? rows.map((r) => r | bit) : rows
  }
  return rows.sort((a, b) => a - b)
}

/** LUT output for (possibly unknown) inputs: known if every consistent row agrees. */
export function lutOutput(init: string, inputs: readonly Logic[]): Logic {
  const outs = new Set(lutRows(inputs).map((r) => truthTable(init)[r].out))
  return outs.size === 1 ? [...outs][0] : 'x'
}

export function lutInitHex(init: string): string {
  return `16'h${parseInt(init, 2).toString(16).toUpperCase().padStart(4, '0')}`
}

export const isOn = (cell: YosysCell<string>, param: string) => {
  const v = cell.parameters[param]
  return v !== undefined && /1/.test(v)
}
