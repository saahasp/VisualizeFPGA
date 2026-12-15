// Canonical Yosys configuration. Owned by the lead; change only via the lead.
// Pure module (no imports) so Node scripts and the Web Worker can both use it.

/** The design source is written to this path in Yosys's virtual filesystem. */
export const YOSYS_INPUT_FILE = 'design.sv'
/** Yosys writes the netlist JSON to this path in its virtual filesystem. */
export const YOSYS_OUTPUT_FILE = 'out.json'

/**
 * SystemVerilog frontend.
 * - 'slang': yosys-slang (`read_slang`), full IEEE 1800 support (packages, structs, interfaces, …).
 *   Built into @yowasp/yosys; MUST run with `--threads 1` (WASM has no threads). Does not record enum
 *   names, and may reorder ports (use sortPortsBySource).
 * - 'verilog': Yosys's built-in `read_verilog -sv` (subset of SV; keeps enum names as attributes).
 */
export type SvFrontend = 'slang' | 'verilog'

/** Default for the gate-level and iCE40 flows. The FSM analysis prefers 'verilog' (see SPEC Phase 5). */
export const DEFAULT_FRONTEND: SvFrontend = 'slang'

/** The Yosys command that reads design.sv with the given frontend. */
export function readCommand(frontend: SvFrontend): string {
  return frontend === 'slang'
    ? `read_slang --threads 1 ${YOSYS_INPUT_FILE}`
    : `read_verilog -sv ${YOSYS_INPUT_FILE}`
}

/**
 * How combinational logic is mapped to ALLOWED_CELLS.
 * - 'direct' (default, Phase 6): Yosys's own simple mapping. Gates keep their `src` (source line) and
 *   `scopename` (instance) attributes. Gate counts are close to ABC's on our examples.
 * - 'abc': `abc -g AND,OR,XOR,MUX` (pre-Phase-6 behaviour). Drops `src` from gates. Use only as a fallback
 *   when 'direct' leaves a cell type outside ALLOWED_CELLS.
 */
export type GateMapping = 'direct' | 'abc'

/**
 * Build the gate-level Yosys script (pass to `runYosys(['-p', script], files)`).
 * `top` omitted => `synth -auto-top`. Synthesizes each module separately, then flattens with
 * `-scopename` so the flat netlist records which instance every cell came from (src/shared/hierarchy.ts).
 */
export function buildYosysScript(
  top?: string,
  frontend: SvFrontend = DEFAULT_FRONTEND,
  mapping: GateMapping = 'direct',
): string {
  const topArg = top ? `-top ${top}` : '-auto-top'
  const read =
    frontend === 'slang'
      ? // slang flattens during elaboration unless told to keep the module hierarchy. --best-effort-hierarchy
        // keeps it where it can (--keep-hierarchy is documented as "may crash").
        `read_slang --threads 1 --best-effort-hierarchy ${YOSYS_INPUT_FILE}`
      : readCommand(frontend)
  return [
    read,
    // -nofsm: keep FSM state registers in the source's encoding (no one-hot recoding), so the live
    // state can be read by name (`state`) and matched to the FSM analysis (src/shared/fsm.ts).
    // No -flatten here: flatten happens last, so cells keep their instance path.
    mapping === 'direct' ? `synth -nofsm -noabc ${topArg}` : `synth -nofsm ${topArg}`,
    // Reduce every flip-flop flavour to three cell types (adds $_NOT_/$_MUX_ logic as needed).
    // Nothing that re-merges flip-flops (opt_dff) may run after this.
    'dfflegalize -cell $_DFF_P_ 01 -cell $_DFF_PP0_ 01 -cell $_DFF_PP1_ 01',
    ...(mapping === 'abc' ? ['abc -g AND,OR,XOR,MUX'] : []),
    'opt_clean',
    'flatten -scopename',
    'opt_clean',
    `write_json ${YOSYS_OUTPUT_FILE}`,
  ].join('; ')
}

/**
 * Every cell type that may appear in a netlist produced by the script above (after the engine removes the
 * metadata-only `$scopeinfo` cells, see hierarchy.ts).
 */
export const ALLOWED_CELLS = [
  '$_BUF_', // Y = A                     (rare; tolerated)
  '$_NOT_', // Y = ~A
  '$_AND_', // Y = A & B
  '$_OR_', //  Y = A | B
  '$_XOR_', // Y = A ^ B
  '$_XNOR_', // Y = ~(A ^ B)             (Phase 6: from `~^` / `^~` with direct mapping)
  '$_MUX_', // Y = S ? B : A
  '$_DFF_P_', //   Q <= D on posedge C
  '$_DFF_PP0_', // Q <= D on posedge C; async reset Q=0 while R==1
  '$_DFF_PP1_', // Q <= D on posedge C; async set   Q=1 while R==1
] as const

export type AllowedCellType = (typeof ALLOWED_CELLS)[number]

/** Minimal shape needed by sortPortsBySource (any YosysModule fits). */
interface PortsAndNets {
  ports: Record<string, unknown>
  netnames: Record<string, { attributes?: Record<string, string> }>
}

/**
 * Reorder `mod.ports` (in place) into source declaration order, using the `src` position
 * ("file:line.col") on each port's netname. Ports without a position keep their relative order at the
 * end. Needed because read_slang can reorder ports (e.g. struct-typed ports after the others).
 * Every flow applies this to its output netlist; consumers may rely on Object.keys(ports) order.
 */
export function sortPortsBySource(mod: PortsAndNets): void {
  const pos = (name: string) => {
    const m = /^[^:|]*:(\d+)\.(\d+)/.exec(mod.netnames[name]?.attributes?.src ?? '')
    return m ? Number(m[1]) * 1e6 + Number(m[2]) : Infinity
  }
  const names = Object.keys(mod.ports)
  const sorted = names.map((n, i) => ({ n, i, k: pos(n) })).sort((a, b) => a.k - b.k || a.i - b.i)
  const entries = sorted.map(({ n }) => [n, mod.ports[n]] as const)
  for (const n of names) delete mod.ports[n]
  for (const [n, p] of entries) mod.ports[n] = p
}

export function isAllowedCell(type: string): type is AllowedCellType {
  return (ALLOWED_CELLS as readonly string[]).includes(type)
}
