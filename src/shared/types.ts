// Shared contracts between engine (src/engine) and UI (src/ui).
// OWNED BY THE LEAD. Engineers must not edit this file; propose changes instead.

import type { AllowedCellType } from './yosys.ts'
export type { AllowedCellType } from './yosys.ts'

// ---------------------------------------------------------------------------
// Yosys `write_json` netlist (subset we rely on). See SPEC.md §Netlist.
// ---------------------------------------------------------------------------

/** A net (one bit of wire) is identified by an integer >= 2, unique within a module. */
export type BitId = number
/** A connection bit: a net id, or a constant. Constants never have a BitId. */
export type Bit = BitId | '0' | '1' | 'x' | 'z'

export type PortDirection = 'input' | 'output' | 'inout'

/** Yosys encodes attribute/parameter values as strings (binary for ints, e.g. "0000…0001"). */
export type YosysAttributes = Record<string, string>

export interface YosysPort {
  direction: PortDirection
  /** LSB first: bits[0] is bit 0 of the port. */
  bits: Bit[]
  offset?: number
  upto?: 0 | 1
  signed?: 0 | 1
}

export interface YosysCell {
  /** 1 = auto-generated name (e.g. "$abc$150$..."); renderer should not show it. */
  hide_name: 0 | 1
  type: AllowedCellType
  parameters: YosysAttributes
  attributes: YosysAttributes
  /** Pin name -> direction, e.g. { A: 'input', B: 'input', Y: 'output' }. */
  port_directions: Record<string, PortDirection>
  /** Pin name -> bits. Every pin of the allowed cells is exactly 1 bit wide. */
  connections: Record<string, Bit[]>
}

export interface YosysNetname {
  /** 1 = auto-generated name; prefer names with hide_name 0 for labels. */
  hide_name: 0 | 1
  bits: Bit[]
  attributes: YosysAttributes
}

export interface YosysModule {
  attributes: YosysAttributes
  parameter_default_values?: YosysAttributes
  ports: Record<string, YosysPort>
  cells: Record<string, YosysCell>
  netnames: Record<string, YosysNetname>
}

export interface YosysNetlist {
  creator: string
  modules: Record<string, YosysModule>
}

// ---------------------------------------------------------------------------
// Logic values
// ---------------------------------------------------------------------------

/** Value of a single net. 'x' = unknown/undriven (also used for 'z'). */
export type Logic = 0 | 1 | 'x'

// ---------------------------------------------------------------------------
// Synthesis API (implemented in src/engine/synth)
// ---------------------------------------------------------------------------

export interface SynthError {
  /** Human-readable message, ANSI color codes stripped, no "ERROR:" prefix. */
  message: string
  /** 1-based line in the user's source, when Yosys reports one. */
  line?: number
}

export type SynthResult =
  | {
      ok: true
      netlist: YosysNetlist
      /** Name of the top module; `netlist.modules[top]` is the flattened design. */
      top: string
      /** Full Yosys log text (ANSI stripped). */
      log: string
    }
  | { ok: false; errors: SynthError[]; log: string }

/**
 * Runs Yosys (in a Web Worker in the browser) with `buildYosysScript(top)`.
 * Never rejects for user errors (bad syntax, disallowed cells): returns ok:false.
 * May reject only for infrastructure failures (e.g. WASM failed to load).
 */
export type SynthesizeFn = (source: string, top?: string) => Promise<SynthResult>

/** Optional progress callback for the ~85 MB first-time WASM download. */
export type SynthProgress = (doneBytes: number, totalBytes: number) => void

// ---------------------------------------------------------------------------
// Simulator API (implemented in src/engine/sim)
// ---------------------------------------------------------------------------

export interface PortInfo {
  name: string
  direction: PortDirection
  width: number
  /** True for inputs that drive the C pin of at least one flip-flop. */
  isClock: boolean
}

export interface Simulator {
  readonly top: string
  /** Top-level ports in declaration order. */
  readonly ports: readonly PortInfo[]
  /** Number of completed step() calls since creation/reset. */
  readonly cycle: number

  /**
   * Drive a top-level input and immediately settle combinational logic.
   * `value`: integer (bit i of the number -> bit i of the port) or an LSB-first Logic array.
   * Driving a clock input directly is allowed and triggers edges as expected.
   * Throws if `name` is not an input port.
   */
  setInput(name: string, value: number | Logic[]): void

  /**
   * One full clock period on every clock input: drive 1 (posedge, settle), then 0 (settle).
   * Increments `cycle`.
   */
  step(): void

  /**
   * Back to power-up: every flip-flop = its `init` attribute if present, else 0
   * (matches iCE40 behaviour); every input = 0; settle; cycle = 0.
   */
  reset(): void

  /** Current value of every net in the top module. Constants are not included. */
  getWireValues(): ReadonlyMap<BitId, Logic>

  /** Current value of every top-level port, LSB-first. */
  getPortValues(): Record<string, Logic[]>

  /** Current values of output ports only, LSB-first. */
  getOutputs(): Record<string, Logic[]>
}

/** Throws if the module contains a cell type outside ALLOWED_CELLS. */
export type CreateSimulatorFn = (netlist: YosysNetlist, top: string) => Simulator

// ---------------------------------------------------------------------------
// Render API (implemented in src/ui/render)
// ---------------------------------------------------------------------------

export type RenderEvent =
  /** User clicked an input port (or one of its bits) to toggle it. */
  | { type: 'toggleInput'; port: string; bit: number }
  /** User selected a cell, or cleared the selection (cell = null). */
  | { type: 'selectCell'; cell: string | null }

/** Props of the main <CircuitView> component exported from src/ui/render. */
export interface CircuitViewProps {
  netlist: YosysNetlist
  top: string
  /** Net values to color wires by. Missing ids render as 'x'. */
  values: ReadonlyMap<BitId, Logic>
  onEvent?: (event: RenderEvent) => void
}
