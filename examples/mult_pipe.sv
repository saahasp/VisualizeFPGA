// 8x8 multiplier, pipelined: the multiply is split over two clock cycles.
// Pipelining experiment, part 2 of 2 (part 1: mult_comb, same function, multiply in one cycle).
//
// Split each operand into 4-bit halves: a = ah*16 + al, b = bh*16 + bl, so
//   a * b = (ah*bh << 8) + (ah*bl << 4) + (al*bh << 4) + al*bl
//
//   a, b ──► [a_r, b_r] ──► four 4x4 products ──► [hh, hl, lh, ll] ──► shift and add ──► [p]
//
// Stage 1 computes four small 4x4 products in parallel; stage 2 adds them up.
// Latency: 3 cycles from setting a, b to the product on p (one more than mult_comb).
// Throughput: still one new product every cycle — while stage 2 adds up the previous pair, stage 1
// already works on the next one.
//
// Compare with mult_comb:
//   - Logic cells / flip-flops: Stats bar and FPGA view (the 32 hh/hl/lh/ll pipeline flip-flops are new).
//   - Estimated Fmax: Timing panel (FPGA view). The longest register-to-register path is now a 4x4
//     multiply or the final add instead of the whole 8x8 multiply, so Fmax goes up (this
//     placement: about 140 MHz here, about 100 MHz for mult_comb).
//   - Latency in cycles: testbench (3 steps here, 2 in mult_comb).
//   - Throughput: one result per cycle in both; the first result just arrives one cycle later.
module mult_pipe (
    input  logic        clk,
    input  logic [7:0]  a,
    input  logic [7:0]  b,
    output logic [15:0] p
);
    logic [7:0] a_r, b_r;
    logic [7:0] hh, hl, lh, ll;  // pipeline registers between the two halves of the multiply

    always_ff @(posedge clk) begin
        a_r <= a;                         // cycle 1: register the inputs
        b_r <= b;
        hh  <= a_r[7:4] * b_r[7:4];       // cycle 2: four 4x4 partial products, in parallel
        hl  <= a_r[7:4] * b_r[3:0];
        lh  <= a_r[3:0] * b_r[7:4];
        ll  <= a_r[3:0] * b_r[3:0];
        p   <= {hh, ll} + ({8'd0, hl} << 4) + ({8'd0, lh} << 4);  // cycle 3: add them up
    end
endmodule
