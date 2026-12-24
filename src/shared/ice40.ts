// iCE40 physical-layer constants and helpers (Phase 3a). Owned by the lead.
import { DEFAULT_FRONTEND, readCommand, type SvFrontend } from './yosys.ts'

// Pure module (only ./yosys.ts) so Node scripts, workers and the UI can all use it.

/** The one device we target: Lattice iCE40-HX1K in the TQ144 package (the iCEstick board). */
export const ICE40_DEVICE = {
  name: 'iCE40-HX1K',
  package: 'tq144',
  board: 'iCEstick',
  /** Device args for nextpnr-ice40. */
  nextpnrArgs: ['--hx1k', '--package', 'tq144'],
  /** Total logic cells (ICESTORM_LC) on the device. */
  logicCells: 1280,
} as const

/** VFS file names for the physical flow. */
export const ICE40_SYNTH_FILE = 'synth_ice40.json'
export const ICE40_PLACED_FILE = 'placed.json'
/** Phase 10: nextpnr's timing report (`--report`), parsed by src/shared/timing.ts. Adds < 0.1 s. */
export const ICE40_REPORT_FILE = 'report.json'

/**
 * Yosys script for the physical flow (reads YOSYS_INPUT_FILE like the gate-level script).
 * Output feeds nextpnr: `--json synth_ice40.json --write placed.json`.
 */
export function buildIce40YosysScript(top?: string, frontend: SvFrontend = DEFAULT_FRONTEND): string {
  const topArg = top ? `-top ${top}` : ''
  // fsm_encoding "none" on every wire: synth_ice40 has no -nofsm, and its FSM recoding (e.g. one-hot)
  // would make the chip power up in a different state than the gate-level view (which uses -nofsm).
  return `${readCommand(frontend)}; setattr -set fsm_encoding "none" w:*; synth_ice40 ${topArg} -json ${ICE40_SYNTH_FILE}`.replace(
    / +/g,
    ' ',
  )
}

/** nextpnr-ice40 argv. Never add --placed-svg/--routed-svg: --routed-svg takes ~150 s even on tiny designs. */
export function buildNextpnrArgs(seed = 1): string[] {
  return [
    ...ICE40_DEVICE.nextpnrArgs,
    '--json',
    ICE40_SYNTH_FILE,
    '--write',
    ICE40_PLACED_FILE,
    '--report',
    ICE40_REPORT_FILE,
    '--seed',
    String(seed),
  ]
}

/**
 * Tile grid of the HX1K: x 0..13, y 0..17 (origin bottom-left, as in nextpnr BEL names "X<x>/Y<y>/…").
 * Verified against nextpnr placements: logic never lands on x=3 or x=10 (block-RAM columns).
 */
export const ICE40_GRID = { width: 14, height: 18, ramColumns: [3, 10] } as const

export type TileKind = 'logic' | 'ram' | 'io' | 'empty'

export function tileKind(x: number, y: number): TileKind {
  const { width, height, ramColumns } = ICE40_GRID
  if (x < 0 || y < 0 || x >= width || y >= height) throw new RangeError(`tile (${x},${y}) is off-grid`)
  const edgeX = x === 0 || x === width - 1
  const edgeY = y === 0 || y === height - 1
  if (edgeX && edgeY) return 'empty' // corners
  if (edgeX || edgeY) return 'io'
  return (ramColumns as readonly number[]).includes(x) ? 'ram' : 'logic'
}

/** Logic cells per logic tile (ICESTORM_LC slots lc0..lc7). */
export const LCS_PER_TILE = 8

/** Cell types that can appear in a placed netlist (nextpnr --write output). Anything else is an error. */
export const ICE40_CELLS = ['ICESTORM_LC', 'SB_IO', 'SB_GB'] as const
export type Ice40CellType = (typeof ICE40_CELLS)[number]

export function isIce40Cell(type: string): type is Ice40CellType {
  return (ICE40_CELLS as readonly string[]).includes(type)
}

/** Plain-English names of placed hard blocks outside ICE40_CELLS (placed and timed, but not simulated). */
export const ICE40_PRIMITIVE_NAMES: Record<string, { short: string; long: string }> = {
  ICESTORM_RAM: { short: 'block RAM', long: 'block RAM (SB_RAM40_4K / ICESTORM_RAM)' },
  ICESTORM_PLL: { short: 'PLL', long: 'PLL (SB_PLL40 / ICESTORM_PLL)' },
  SB_WARMBOOT: { short: 'warm boot', long: 'warm boot (SB_WARMBOOT)' },
}

/** "Simulation unavailable: block RAM (SB_RAM40_4K / ICESTORM_RAM) isn't supported by the simulator yet." */
export function unsimulatedMessage(types: readonly string[]): string {
  const names = [...new Set(types)].map((t) => ICE40_PRIMITIVE_NAMES[t]?.long ?? t)
  const verb = names.length > 1 ? "aren't" : "isn't"
  return `Simulation unavailable: ${names.join(' and ')} ${verb} supported by the simulator yet. Placement and timing are still shown.`
}

/** Short form for banners: "block RAM" (unknown types as-is). */
export function unsimulatedShortName(types: readonly string[]): string {
  return [...new Set(types)].map((t) => ICE40_PRIMITIVE_NAMES[t]?.short ?? t).join(' and ')
}

/**
 * Evaluate a LUT4. `init` is LUT_INIT as Yosys writes it: a 16-char binary string, MSB first
 * (init[0] is bit 15). Output = bit (I0 + 2·I1 + 4·I2 + 8·I3) of the INIT value.
 */
export function lutBit(init: string, i0: 0 | 1, i1: 0 | 1, i2: 0 | 1, i3: 0 | 1): 0 | 1 {
  if (!/^[01]{16}$/.test(init)) throw new Error(`bad LUT_INIT "${init}"`)
  const index = i0 + 2 * i1 + 4 * i2 + 8 * i3
  return init[15 - index] === '1' ? 1 : 0
}

/**
 * SystemVerilog for a module computing the same function as a LUT4, for "explode a LUT into gates":
 * feed it to synthesize(src, name) and render the result with the gate-level CircuitView.
 */
export function lutInitToVerilog(init: string, name = 'lut4'): string {
  if (!/^[01]{16}$/.test(init)) throw new Error(`bad LUT_INIT "${init}"`)
  return [
    `module ${name} (input logic I0, input logic I1, input logic I2, input logic I3, output logic O);`,
    `  localparam logic [15:0] INIT = 16'b${init};`,
    `  assign O = INIT[{I3, I2, I1, I0}];`,
    `endmodule`,
    ``,
  ].join('\n')
}
