// Designs for the differential tests: every bundled example plus small modules from the audit.
import cpu8Source from '../stress/cpu8.sv?raw'
import mult8Source from '../stress/mult8.sv?raw'
import { EXAMPLES } from '../../src/shared/examples.ts'
import type { PlacedDesign, YosysNetlist } from '../../src/shared/types.ts'
import type { ClockSpec } from './harness.ts'

export interface DiffDesign {
  name: string
  top: string
  source: string
  /** Pre-built netlists (examples use the checked-in fixtures, produced by the same flow as the app). */
  fixture?: { netlist: YosysNetlist; placed: PlacedDesign }
  /** Omitted: derived from the simulator's recognized 1-bit clock port (if any). */
  clock?: ClockSpec
  /** Omitted: an input named `rst` (active high) if present. */
  reset?: { port: string; active: 0 | 1 } | null
  /** Default: 1 for clocked designs (reset cycle / first capture), 0 for combinational ones. */
  warmup?: number
  /** Why Icarus can't run this design's RTL (the case is then gate vs iCE40 only). */
  noIcarus?: string
  /** Pulse modes that are a KNOWN bug today: run as `it.fails` so a fix flips them red. */
  knownFail?: { mode: 'step' | 'manual'; reason: string }[]
}

/** The audit's ready/valid one-stage pipe register (AUDIT/VisualizeFPGA-checks.mjs). */
export const PIPE_SOURCE = `module pipe(input clk, rst, valid, ready, input [7:0] d, output reg full, output reg [7:0] q,
  output accept);
  assign accept = !full || ready;
  always @(posedge clk) if (rst) begin full <= 0; q <= 0; end else if (accept) begin full <= valid; if (valid) q <= d; end
endmodule
`

export const PACKED_CLOCK_SOURCE = `module packed_clock(input [1:0] p, output reg q);
  always @(posedge p[0]) q <= p[1];
endmodule
`

export const NEGEDGE_SOURCE = `module negedge_flop(input clk, d, output reg q);
  always @(negedge clk) q <= d;
endmodule
`

export const SIGNED_MULT_SOURCE = `module smul4(input signed [3:0] a, b, output signed [7:0] y);
  assign y = a * b;
endmodule
`

export const DESIGNS: DiffDesign[] = [
  ...EXAMPLES.map((ex): DiffDesign => ({
    name: ex.name,
    top: ex.name,
    source: ex.source,
    fixture: { netlist: ex.fixture, placed: ex.placed },
    ...(ex.name === 'sv_alu'
      ? { noIcarus: 'Icarus 13 rejects the interface/modport and the named assignment pattern' }
      : {}),
  })),
  { name: 'pipe (ready/valid)', top: 'pipe', source: PIPE_SOURCE },
  { name: 'negedge flop', top: 'negedge_flop', source: NEGEDGE_SOURCE, reset: null },
  {
    name: 'packed clock p[0]',
    top: 'packed_clock',
    source: PACKED_CLOCK_SOURCE,
    clock: { port: 'p', bit: 0 },
    reset: null,
    knownFail: [
      {
        mode: 'step',
        // TODO(packed clock): remove once the kernel fix lands (audit: bit-specific stepping). Today step()
        // drives the whole port p high, not just p[0], so q captures 1 every cycle instead of p[1].
        reason: 'step() pulses all of p, not p[0]',
      },
    ],
  },
  { name: 'signed 4x4 multiply', top: 'smul4', source: SIGNED_MULT_SOURCE },
  { name: 'mult8 (stress)', top: 'mult8', source: mult8Source },
  { name: 'cpu8 (stress)', top: 'cpu8', source: cpu8Source },
]
