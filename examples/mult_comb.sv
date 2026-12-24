// 8x8 multiplier, one register stage on each side of a purely combinational multiply.
// Pipelining experiment, part 1 of 2 (part 2: mult_pipe, same function with an extra register stage).
//
//   a, b ──► [a_r, b_r] ──► a_r * b_r (whole multiply in one clock cycle) ──► [p]
//
// Latency: 2 cycles from setting a, b to the product on p. Throughput: one new product every cycle.
// The clock period must fit the entire multiplier (register → all partial products and adders →
// register), so this is the longest path and sets Fmax.
//
// Compare with mult_pipe:
//   - Logic cells / flip-flops: Stats bar and FPGA view (mult_pipe adds pipeline registers).
//   - Estimated Fmax: Timing panel (FPGA view). mult_pipe's longest path is a 4x4
//     multiply instead, so its Fmax is higher (this placement: about 100 MHz here,
//     about 140 MHz for mult_pipe).
//   - Latency in cycles: testbench (here the product appears 2 steps after the inputs; mult_pipe needs 3).
//   - Throughput: both accept new inputs every cycle and produce one result per cycle.
module mult_comb (
    input  logic        clk,
    input  logic [7:0]  a,
    input  logic [7:0]  b,
    output logic [15:0] p
);
    logic [7:0] a_r, b_r;

    always_ff @(posedge clk) begin
        a_r <= a;          // cycle 1: register the inputs
        b_r <= b;
        p   <= a_r * b_r;  // cycle 2: the whole 8x8 multiply between two registers
    end
endmodule
