// Shared contracts between engine (src/engine) and UI (src/ui).
// OWNED BY THE LEAD. Engineers must not edit this file; propose changes instead.

import type { AllowedCellType, SvFrontend } from './yosys.ts'
import type { Ice40CellType, TileKind } from './ice40.ts'
import type { HierarchyNode } from './hierarchy.ts'
export type { HierarchyNode, SourceRange } from './hierarchy.ts'
export type { AllowedCellType, SvFrontend } from './yosys.ts'
export type { Ice40CellType, TileKind } from './ice40.ts'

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

/** `T`: allowed cell types. Defaults to the gate-level set; placed netlists use Ice40CellType. */
export interface YosysCell<T extends string = AllowedCellType> {
  /** 1 = auto-generated name (e.g. "$abc$150$..."); renderer should not show it. */
  hide_name: 0 | 1
  type: T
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

export interface YosysModule<T extends string = AllowedCellType> {
  attributes: YosysAttributes
  parameter_default_values?: YosysAttributes
  ports: Record<string, YosysPort>
  cells: Record<string, YosysCell<T>>
  netnames: Record<string, YosysNetname>
}

export interface YosysNetlist<T extends string = AllowedCellType> {
  creator: string
  modules: Record<string, YosysModule<T>>
}

// ---------------------------------------------------------------------------
// Logic values
// ---------------------------------------------------------------------------

/** Value of a single net. 'x' = unknown/undriven (also used for 'z'). */
export type Logic = 0 | 1 | 'x'

// ---------------------------------------------------------------------------
// Synthesis API (implemented in src/engine/synth)
// ---------------------------------------------------------------------------

/**
 * Why a flow failed, for messages and UI (optional: unclassified errors have none).
 * - 'invalid-hdl': the source doesn't parse/elaborate (syntax errors, unknown names, missing top module).
 * - 'too-large': doesn't fit on the iCE40-HX1K (logic cells, I/O pins, global buffers, routing).
 * - 'unsupported-primitive': a hard block the simulator can't model yet (e.g. block RAM).
 * - 'unsupported-construct': valid HDL outside the supported subset (latches, negative-edge flip-flops…).
 */
export type ErrorKind = 'invalid-hdl' | 'too-large' | 'unsupported-primitive' | 'unsupported-construct'

export interface SynthError {
  /** Human-readable message, ANSI color codes stripped, no "ERROR:" prefix. */
  message: string
  /** 1-based line in the user's source, when Yosys reports one. */
  line?: number
  /** Classification (src/engine/synth/classify.ts). Absent = unclassified. */
  kind?: ErrorKind
}

/**
 * Options shared by every flow (synthesize, placeAndRoute, analyzeDesign).
 * `frontend`: 'auto' (default) = the flow's preferred frontend, then the other one if that fails
 * (see SPEC Phase 5); or force 'slang' / 'verilog' (no fallback).
 */
export interface FlowOptions {
  frontend?: SvFrontend | 'auto'
}

/** Which frontend produced an ok result, and why a fallback happened. Optional for compatibility. */
export interface FrontendInfo {
  /**
   * Phase 7: true when the result is a bundled example fixture (src/shared/precomputed.ts), shown
   * instantly instead of running the tools. Same content as a real run with default options.
   */
  precomputed?: boolean
  frontend?: SvFrontend
  /** E.g. the preferred frontend's errors when the fallback was used. Show them as warnings. */
  warnings?: SynthError[]
}

export type SynthResult =
  | ({
      ok: true
      netlist: YosysNetlist
      /** Name of the top module; `netlist.modules[top]` is the flattened design. */
      top: string
      /**
       * Phase 6: module instance tree (src/shared/hierarchy.ts). Always set by `synthesize`; optional only
       * so older literals still typecheck. Absent => treat the design as flat (top node only).
       */
      hierarchy?: HierarchyNode
      /** Full Yosys log text (ANSI stripped). */
      log: string
    } & FrontendInfo)
  | { ok: false; errors: SynthError[]; log: string }

/**
 * Runs Yosys (in a Web Worker in the browser) with `buildYosysScript(top)`.
 * Never rejects for user errors (bad syntax, disallowed cells): returns ok:false.
 * May reject only for infrastructure failures (e.g. WASM failed to load).
 */
export type SynthesizeFn = (source: string, top?: string, opts?: FlowOptions) => Promise<SynthResult>

/** Optional progress callback for the ~85 MB first-time WASM download. */
export type SynthProgress = (doneBytes: number, totalBytes: number) => void

/** Phase 7: what a flow reported with default options (tests/fixtures/meta.json, src/shared/examples.ts). */
export interface FlowMeta {
  frontend: SvFrontend
  warnings: SynthError[]
}
export interface ExampleMeta {
  synth: FlowMeta
  pnr: FlowMeta
  analysis: FlowMeta
}

/** Phase 7: the WASM tools the engine worker can load. */
export type EngineTool = 'yosys' | 'nextpnr'

/**
 * Phase 7 (implemented in src/engine/synth/index.ts): download (or read from Cache Storage) and compile
 * `tool` in the engine worker without running a design, reporting bytes to the existing progress
 * callbacks. Idempotent and concurrency-safe: calls while loading share one promise; calls after it is
 * ready resolve at once. Never rejects: resolves false if loading failed (the next real run retries).
 * A real synthesize/placeAndRoute issued meanwhile must not wait for anything but the same download.
 */
export type PreloadFn = (tool: EngineTool) => Promise<boolean>

// ---------------------------------------------------------------------------
// Simulator API (implemented in src/engine/sim)
// ---------------------------------------------------------------------------

export interface PortInfo {
  name: string
  direction: PortDirection
  width: number
  /** True for inputs that drive the C pin of at least one flip-flop. */
  isClock: boolean
  /**
   * Indices (LSB-first) of the bits of this input that drive a flip-flop clock; step() pulses exactly
   * these bits. Empty for non-clock ports. Optional so older mocks compile; both simulators set it.
   */
  clockBits?: readonly number[]
}

export interface Simulator {
  readonly top: string
  /** Top-level ports in declaration order. */
  readonly ports: readonly PortInfo[]
  /** Number of completed step() calls since creation/reset. */
  readonly cycle: number
  /**
   * Flip-flops whose clock is not driven (directly or through buffers/inverters) by any input bit, e.g. a
   * gated clock `posedge (clk & en)`: step() does not clock them; only driving inputs does. Flip-flops
   * with a constant clock are not counted. Optional so older mocks compile; both simulators set it.
   */
  readonly unclockedFlops?: number

  /**
   * Drive a top-level input and immediately settle combinational logic.
   * `value`: integer (bit i of the number -> bit i of the port) or an LSB-first Logic array.
   * Driving a clock input directly is allowed and triggers edges as expected.
   * Throws if `name` is not an input port.
   */
  setInput(name: string, value: number | Logic[]): void

  /**
   * One full clock period on every clock bit (PortInfo.clockBits): drive 1 (posedge, settle), then 0
   * (settle). Other bits of the same port are left unchanged.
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

  /**
   * Phase 8: copy the complete state (flip-flops, inputs, cycle). Cheap enough to take one per step for
   * thousands of steps (store only what restore needs, not every net). Optional in the type only so
   * older mocks compile; createSimulator and createIce40Simulator always implement it.
   */
  snapshot?(): SimSnapshot
  /**
   * Phase 8: return to a state from snapshot() of this same simulator, then settle. Afterwards every
   * getter matches what it returned when the snapshot was taken. Throws for a foreign snapshot.
   */
  restore?(s: SimSnapshot): void
}

/** Phase 8: opaque, immutable simulator state (see Simulator.snapshot). */
export interface SimSnapshot {
  readonly cycle: number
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

// ---------------------------------------------------------------------------
// Phase 3a: iCE40 physical layer. See SPEC.md §Phase 3a and src/shared/ice40.ts.
// ---------------------------------------------------------------------------

/** A placement site, parsed from NEXTPNR_BEL "X<x>/Y<y>/<slot>". */
export interface Bel {
  x: number
  y: number
  /** 'lc0'..'lc7' (logic cell), 'io0'/'io1' (I/O), 'gb' (global buffer). */
  slot: string
}

export interface PlacedCell {
  /** Cell name in the placed netlist. */
  name: string
  type: Ice40CellType
  bel: Bel
  /** Raw cell from the placed netlist (parameters such as LUT_INIT, DFF_ENABLE; connections). */
  cell: YosysCell<Ice40CellType>
}

/** One routed hop: a wire, optionally entered through a pip (programmable switch). */
export interface RouteSegment {
  /** Tile the wire belongs to (from "X<x>/Y<y>/<wire>"). */
  x: number
  y: number
  /** Wire name without the tile prefix, e.g. "lutff_global:clk", "glb_netwk_4". */
  wire: string
  /** Pip that drives this wire, without the tile prefix; '' for the net's source wire. */
  pip: string
}

export interface PlacedNet {
  /** Net name in the placed netlist (hide_name 0 => a user-visible signal name). */
  name: string
  hide_name: 0 | 1
  bit: BitId
  /** Parsed from the ROUTING attribute ("wire;pip;strength;" repeated). Empty if unrouted. */
  routing: RouteSegment[]
}

export interface PlacedDesign {
  device: string
  /** The user's top module name (nextpnr renames the module to "top"). */
  top: string
  /** nextpnr --write output, as-is. Its only module is `netlist.modules.top`. */
  netlist: YosysNetlist<Ice40CellType>
  cells: PlacedCell[]
  nets: PlacedNet[]
  utilization: { logicCells: number; logicCellsTotal: number; io: number }
  /**
   * The user's port names in declaration order (from the synth_ice40 netlist; nextpnr's `ports` are
   * reordered). Use this, not Object.keys(netlist.modules.top.ports), wherever order matters.
   */
  portOrder: string[]
  /** Phase 10: nextpnr's timing report (src/shared/timing.ts). Absent on old fixtures only. */
  timing?: TimingReport
  /**
   * Placed cells the iCE40 simulator can't model (e.g. ICESTORM_RAM). They are NOT in `cells` (but are
   * in `netlist`). Present => the chip can't be simulated; placement, routing and timing are still valid.
   */
  unsimulated?: UnsimulatedCells
}

export interface UnsimulatedCells {
  /** kind 'unsupported-primitive'; message starts with "Simulation unavailable:". */
  error: SynthError
  cells: { name: string; type: string; bel: Bel }[]
}

export type PnrResult =
  | ({ ok: true; design: PlacedDesign; log: string } & FrontendInfo)
  | { ok: false; errors: SynthError[]; log: string }

/**
 * Synthesize for iCE40 (buildIce40YosysScript) then place & route (buildNextpnrArgs), in a Web Worker.
 * Same error rules as SynthesizeFn: user errors -> ok:false; rejects only on infrastructure failure.
 */
export type PlaceAndRouteFn = (source: string, top?: string, opts?: FlowOptions) => Promise<PnrResult>

/**
 * Simulator over a placed netlist (ICESTORM_LC / SB_IO / SB_GB). Throws if `design.unsimulated` is set.
 * Same Simulator interface:
 * ports are the user's top-level ports; getWireValues() is keyed by the placed netlist's BitIds.
 * Must agree with the gate-level simulator on every output, every cycle, for the same inputs.
 */
export type CreateIce40SimulatorFn = (design: PlacedDesign) => Simulator

/** Props of the <ChipView> component exported from src/ui/chip. */
export interface ChipViewProps {
  design: PlacedDesign
  /** Values from the iCE40 simulator (placed-netlist BitIds). Missing ids render as 'x'. */
  values: ReadonlyMap<BitId, Logic>
  onEvent?: (event: RenderEvent) => void
  /**
   * "Explode" a LUT: gate-level netlist for a LUT_INIT (the app implements this with
   * synthesize(lutInitToVerilog(init), 'lut4')). Render the result with <CircuitView>.
   */
  explodeLut?: (lutInit: string) => Promise<SynthResult>
}

/** For drawing: the kind of every tile, row-major from y = 0. */
export type TileMap = TileKind[][]

// ---------------------------------------------------------------------------
// Phase 4: FSM-D analysis and waveforms. See SPEC.md §Phase 4 and src/shared/fsm.ts.
// ---------------------------------------------------------------------------

/** One bit of an FSM control input (status signal) or control output. */
export interface FsmSignal {
  /** Display label: "start", "a_in[2]", or for internal nets the driver, e.g. "$eq @ line 29". */
  label: string
  /** Netname in the analysis netlist (null for constants / unknown). */
  net: string | null
  /** Bit index within that netname. */
  index: number
  /** 'port' = top-level port; 'named' = a user-named wire; 'internal' = generated by Yosys. */
  kind: 'port' | 'named' | 'internal'
}

export interface FsmState {
  /** State code, MSB-first binary, as in the source (e.g. "01"). */
  code: string
  /** Enum name from `typedef enum` (e.g. "CALC"), or null if the source used plain constants. */
  name: string | null
  reset: boolean
}

export interface FsmTransition {
  /** Indices into FsmInfo.states. */
  from: number
  to: number
  /** Condition per FsmInfo.inputs bit (same order): '1', '0', or '-' (don't care). */
  when: ('0' | '1' | '-')[]
  /** Value per FsmInfo.outputs bit (same order) while taking this transition. */
  outputs: Logic[]
}

export interface FsmInfo {
  /** The `$fsm` cell in the analysis netlist. */
  cell: string
  /** State register name (e.g. "state"); the same netname exists in the gate-level netlist. */
  name: string
  stateBits: number
  states: FsmState[]
  /** Index into states, or null when Yosys found no reset state. */
  resetState: number | null
  /** Status signals (into the controller), LSB-first as CTRL_IN. */
  inputs: FsmSignal[]
  /** Control signals (out of the controller), LSB-first as CTRL_OUT. */
  outputs: FsmSignal[]
  transitions: FsmTransition[]
}

export interface DesignAnalysis {
  top: string
  /**
   * Word-level netlist from buildAnalysisScript: datapath cells ($add, $sub, $mux, $pmux, $eq, $gt, $dff, …)
   * plus one `$fsm` cell per controller. Everything that is not `$fsm` is datapath.
   */
  netlist: YosysNetlist<string>
  /** parseFsms(netlist, top). Empty when the design has no detectable FSM. */
  fsms: FsmInfo[]
}

export type AnalysisResult =
  | ({ ok: true; analysis: DesignAnalysis; log: string } & FrontendInfo)
  | { ok: false; errors: SynthError[]; log: string }

/** Runs buildAnalysisScript in the engine worker. Same error rules as SynthesizeFn. */
export type AnalyzeDesignFn = (source: string, top?: string, opts?: FlowOptions) => Promise<AnalysisResult>

/** A signal shown in the waveform viewer. */
export interface TraceSignal {
  /** Port or netname, e.g. "count", "state". */
  name: string
  width: number
  kind: 'input' | 'output' | 'internal'
  /** Bits in the gate-level netlist, LSB-first. */
  bits: Bit[]
  /**
   * Clock inputs only (PortInfo.isClock): the edge the flip-flops it drives react to, after following
   * buffers/inverters ('unknown' = none could be traced). The waveform and VCD draw a synthetic pulse
   * (high, then low) for it within every Step sample.
   */
  clock?: 'posedge' | 'negedge' | 'both' | 'unknown'
  /**
   * When this signal takes its new value within a Step sample: absent = at the rising clock edge
   * (posedge registers); 'fall' = at the falling edge (negedge registers, logic that reads the clock).
   */
  stepPhase?: 'fall'
}

/**
 * A Step sample: sim.cycle advanced since the previous sample (a full clock period ran in between).
 * Other samples are input changes or resets. The first sample has nothing to compare with: false.
 */
export function isStepSample(samples: readonly TraceSample[], i: number): boolean {
  return i > 0 && i < samples.length && samples[i].cycle > samples[i - 1].cycle
}

export interface TraceSample {
  /** sim.cycle when sampled. Several samples can share a cycle (input changes between steps). */
  cycle: number
  /** One LSB-first value per signal, aligned with Trace.signals. */
  values: Logic[][]
}

export interface Trace {
  signals: TraceSignal[]
  samples: TraceSample[]
}

export interface TraceRecorder {
  /**
   * Current trace. A new object (new `samples` array) after every sample()/clear(), so React can
   * compare by reference.
   */
  readonly trace: Trace
  /** Append the simulator's current values (call after every setInput/step/reset). */
  sample(): void
  clear(): void
  /** Standard VCD text (one timestep per sample; `$var` per signal). */
  toVcd(): string
  /**
   * Phase 8 (time travel): simulator state at sample `index` (restore it to jump back), or undefined if
   * out of range. Optional in the type only; createTraceRecorder always implements it.
   */
  snapshotAt?(index: number): SimSnapshot | undefined
  /** Phase 8: drop every sample after `index` (rewind, then continue from there). New trace object. */
  truncate?(index: number): void
}

/**
 * Records every top-level port and every user-named wire (hide_name 0) of the gate-level netlist.
 * `maxSamples` (default 10_000) drops the oldest samples beyond the limit.
 */
export type CreateTraceRecorderFn = (
  sim: Simulator,
  netlist: YosysNetlist,
  top: string,
  opts?: { maxSamples?: number },
) => TraceRecorder

/** Props of <FsmdView> exported from src/ui/fsmd. */
export interface FsmdViewProps {
  analysis: DesignAnalysis
  /** Gate-level netlist + values, to find each FSM's current state (currentStateIndex). */
  netlist: YosysNetlist
  top: string
  values: ReadonlyMap<BitId, Logic>
  /** The previous sample's values, to animate the transition just taken. */
  previousValues?: ReadonlyMap<BitId, Logic>
  onEvent?: (event: RenderEvent) => void
}

/** Props of <WaveformView> exported from src/ui/wave. */
export interface WaveformViewProps {
  trace: Trace
  /** For showing state signals by name (e.g. "CALC" instead of 01). */
  fsms?: FsmInfo[]
  /** Highlighted sample index (e.g. the latest); the user can move it. */
  cursor?: number
  onCursorChange?: (sample: number) => void
}

// ---------------------------------------------------------------------------
// Phase 9: testbenches (language in SPEC.md § Phase 9; implemented in src/engine/testbench)
// ---------------------------------------------------------------------------

/** Expected bit in a check: a Logic value, or '?' = don't care. */
export type TbBit = Logic | '?'

/** One parsed command. `line` is 1-based in the testbench text. Values are LSB-first, port width. */
export type TbCommand =
  | { kind: 'set'; line: number; port: string; value: Logic[] }
  | { kind: 'step'; line: number; count: number }
  | { kind: 'reset'; line: number }
  | { kind: 'check'; line: number; port: string; op: '==' | '!='; expected: TbBit[]; message?: string }

export interface TbError {
  /** 1-based line (and column, when known) in the testbench text. */
  line: number
  col?: number
  message: string
}

export type TbParseResult = { ok: true; commands: TbCommand[] } | { ok: false; errors: TbError[] }

/** Parse testbench text against a design's ports. Never throws; reports every error it can find. */
export type ParseTestbenchFn = (text: string, ports: readonly PortInfo[]) => TbParseResult

export interface TbCheck {
  line: number
  port: string
  op: '==' | '!='
  expected: TbBit[]
  actual: Logic[]
  pass: boolean
  /** Trace sample index the check looked at (= the latest sample when it ran). */
  sample: number
  /** Simulator cycle at that moment. */
  cycle: number
  message?: string
}

export type TestbenchResult =
  | {
      ok: true
      checks: TbCheck[]
      passed: number
      failed: number
      /** Samples recorded by this run (the recorder was cleared first). */
      samples: number
      cycles: number
    }
  | { ok: false; errors: TbError[] }

/**
 * Parse and run a testbench on `sim`: clear `recorder`, sim.reset(), sample; then each set/step/reset
 * runs and is followed by recorder.sample(); checks compare against the current values and do not
 * sample. Synchronous. Leaves the simulator in its final state (time travel uses recorder.snapshotAt).
 * Parse errors: nothing runs. Runtime limit: MAX_TB_CYCLES total cycles (then an error at that line).
 */
export type RunTestbenchFn = (text: string, sim: Simulator, recorder: TraceRecorder) => TestbenchResult

/**
 * A testbench run that can be advanced in pieces (so the UI can yield between them and cancel).
 * Same semantics as RunTestbenchFn; runTestbench(text, sim, rec) = startTestbench(...) advanced to the end.
 */
export interface TbRunner {
  /** Finished (all commands ran, or an error stopped it). Parse/limit errors: done before anything ran. */
  readonly done: boolean
  /** recorder.sample() calls so far (including samples the recorder has since dropped). */
  readonly taken: number
  /** Clock cycles run so far, and in total (step counts are literals, so known up front). */
  readonly cycles: number
  readonly totalCycles: number
  /** Line of the command being run (0 before the first). */
  readonly line: number
  /** Run until done or until `maxSamples` more samples were taken (default: to the end). True when done. */
  advance(maxSamples?: number): boolean
  /**
   * The result so far: when done, the full result; otherwise the checks up to now (a stopped run).
   * Check sample indices are relative to the recorder's trace at the time of the call.
   */
  result(): TestbenchResult
}

export interface TbRunOptions {
  /** Called right after each check is evaluated (the simulator is still at that moment). */
  onCheck?: (check: TbCheck) => void
}

export type StartTestbenchFn = (
  text: string,
  sim: Simulator,
  recorder: TraceRecorder,
  opts?: TbRunOptions,
) => TbRunner

/** Safety limit for one testbench run. */
export const MAX_TB_CYCLES = 100_000

// ---------------------------------------------------------------------------
// Phase 10: timing. See SPEC.md §Phase 10 and src/shared/timing.ts.
// ---------------------------------------------------------------------------

/** Where a timing path starts and ends: a register (clocked) or a top-level port. */
export type PathKind = 'reg-to-reg' | 'in-to-reg' | 'reg-to-out' | 'in-to-out'

/** One end of a step in nextpnr's report: a placed cell (PlacedCell.name), its port, its tile. */
export interface TimingPin {
  cell: string
  port: string
  /** Tile (x, y), as in PlacedCell.bel. */
  loc: [number, number]
}

/** One step of a real (placed and routed) path, from nextpnr's --report. */
export interface TimingStep {
  /** 'source' = from an input pin; 'clk-to-q' = register output; 'setup' = register input requirement. */
  type: 'source' | 'clk-to-q' | 'logic' | 'routing' | 'setup'
  delayNs: number
  from: TimingPin
  to: TimingPin
  /** Routing steps: the net (PlacedNet.name). */
  net?: string
  /** Lines in the user's design this step comes from (routing steps only; may be empty). */
  lines: number[]
}

export interface TimingPath {
  kind: PathKind
  /** The user's clock port (e.g. "clk") for paths that start or end at a register; null for in-to-out. */
  clock: string | null
  /** Sum of the step delays. For reg-to-reg this is the clock period limit (fmax = 1000 / delayNs). */
  delayNs: number
  steps: TimingStep[]
  /** Union of the steps' lines, sorted. */
  lines: number[]
}

export interface ClockTiming {
  /** The user's clock port, e.g. "clk". */
  port: string
  /** nextpnr's clock net name, e.g. "clk$SB_IO_IN_$glb_clk". */
  net: string
  fmaxMHz: number
  /** What nextpnr checked against (its default, 12 MHz = the iCEstick oscillator). */
  constraintMHz: number
}

/** nextpnr's timing analysis of a placed design. */
export interface TimingReport {
  clocks: ClockTiming[]
  /** The worst path of each kind nextpnr reports, slowest first. */
  paths: TimingPath[]
}

/** A combinational path in the gate-level netlist, counted in gates (unit delay per gate). */
export interface GatePath {
  kind: PathKind
  /** Gate cells along the path, start to end. Registers are not included. depth = cells.length (>= 1). */
  cells: string[]
  /** Nets along the path: bits[0] = the start net, bits[i + 1] = output of cells[i]. */
  bits: BitId[]
  /** Start: an input port bit or a register (its cell name); end: an output port bit or a register. */
  from: { port: string; bit: number } | { cell: string }
  to: { port: string; bit: number } | { cell: string }
  /** Union of the cells' source lines (srcLines of each cell's `src`), sorted. */
  lines: number[]
}

export interface GateDepthReport {
  /** The deepest path of each kind present (at most 4), deepest first; ties broken deterministically. */
  paths: GatePath[]
}

/**
 * Logic depth of a gate-level design (SynthResult.netlist, module `top`). Pure and synchronous; must stay
 * fast on big designs (linear in netlist size). Never throws on a valid netlist.
 */
export type AnalyzeGateDepthFn = (netlist: YosysNetlist, top: string) => GateDepthReport
