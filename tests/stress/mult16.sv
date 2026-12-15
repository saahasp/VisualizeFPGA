module mult16 (input logic [15:0] a, b, output logic [31:0] p);
  assign p = a * b;
endmodule
