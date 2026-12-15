// tiny accumulator CPU: 16x8 program ROM, 8-bit ACC, 4 opcodes
module cpu8 (input logic clk, rst, input logic [7:0] in_port, output logic [7:0] acc, output logic [3:0] pc);
  logic [7:0] rom [16];
  initial for (int i = 0; i < 16; i++) rom[i] = 8'(i * 37 + 11);
  logic [7:0] instr;
  assign instr = rom[pc];
  always_ff @(posedge clk) begin
    if (rst) begin acc <= '0; pc <= '0; end
    else begin
      pc <= pc + 1;
      case (instr[7:6])
        2'd0: acc <= acc + {4'd0, instr[3:0]};
        2'd1: acc <= acc ^ in_port;
        2'd2: acc <= {acc[6:0], acc[7]};
        default: if (acc[0]) pc <= instr[3:0];
      endcase
    end
  end
endmodule
