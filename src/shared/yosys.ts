// Canonical Yosys configuration. Owned by the lead; change only via the lead.
// Pure module (no imports) so Node scripts and the Web Worker can both use it.

/** The design source is written to this path in Yosys's virtual filesystem. */
export const YOSYS_INPUT_FILE = 'design.sv'
/** Yosys writes the netlist JSON to this path in its virtual filesystem. */
export const YOSYS_OUTPUT_FILE = 'out.json'

/**
 * Build the Yosys script (pass to `runYosys(['-p', script], files)`).
 * `top` omitted => `synth -auto-top`.
 */
export function buildYosysScript(top?: string): string {
  const topArg = top ? `-top ${top}` : '-auto-top'
  return [
    `read_verilog -sv ${YOSYS_INPUT_FILE}`,
    // -nofsm: keep FSM state registers in the source's encoding (no one-hot recoding), so the live
    // state can be read by name (`state`) and matched to the FSM analysis (src/shared/fsm.ts).
    `synth -flatten -nofsm ${topArg}`,
    // Reduce every flip-flop flavour to three cell types (adds $_NOT_/$_MUX_ logic as needed).
    'dfflegalize -cell $_DFF_P_ 01 -cell $_DFF_PP0_ 01 -cell $_DFF_PP1_ 01',
    // Map combinational logic to simple 2-input gates + 2:1 mux ($_NOT_ is always allowed).
    'abc -g AND,OR,XOR,MUX',
    'opt_clean',
    `write_json ${YOSYS_OUTPUT_FILE}`,
  ].join('; ')
}

/** Every cell type that may appear in a netlist produced by the script above. */
export const ALLOWED_CELLS = [
  '$_BUF_', // Y = A                     (rare; tolerated)
  '$_NOT_', // Y = ~A
  '$_AND_', // Y = A & B
  '$_OR_', //  Y = A | B
  '$_XOR_', // Y = A ^ B
  '$_MUX_', // Y = S ? B : A
  '$_DFF_P_', //   Q <= D on posedge C
  '$_DFF_PP0_', // Q <= D on posedge C; async reset Q=0 while R==1
  '$_DFF_PP1_', // Q <= D on posedge C; async set   Q=1 while R==1
] as const

export type AllowedCellType = (typeof ALLOWED_CELLS)[number]

export function isAllowedCell(type: string): type is AllowedCellType {
  return (ALLOWED_CELLS as readonly string[]).includes(type)
}
