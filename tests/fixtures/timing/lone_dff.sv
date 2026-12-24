module lone_dff(input clk, d, output reg q);
  always @(posedge clk) q <= d;
endmodule
