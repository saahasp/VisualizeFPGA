// 4-bit counter with a clock enable: counts only on clock edges where en = 1.
//
// The right way to "pause" a register on an FPGA is a clock enable: keep the flip-flops on the one
// global clock and decide inside the always block whether they load a new value. On iCE40 this maps to
// the flip-flop's own enable pin (an SB_DFFE / SB_DFFESR cell; look for it in the FPGA view), so the
// clock stays clean and the timing tools can analyze it.
//
// Don't gate the clock instead, e.g.  always_ff @(posedge (clk & en)) ...
//   - the AND gate puts logic on the clock path: extra delay and skew versus every other flip-flop;
//   - a change on en while clk is high makes a glitch, i.e. a spurious clock edge;
//   - the clock leaves the dedicated global clock network, and timing analysis can no longer check it.
// This tool also can't drive such a design: Step pulses inputs it recognizes as clocks, and it does not
// recognize "clk & en" as one, so Step advances the cycle counter without the flip-flops ever capturing.
module enable_counter (
    input  logic       clk,
    input  logic       rst,
    input  logic       en,
    output logic [3:0] count
);
    always_ff @(posedge clk) begin
        if (rst)     count <= 4'd0;
        else if (en) count <= count + 4'd1;  // en = 0: keep the old value (flip-flop enable)
    end
endmodule
