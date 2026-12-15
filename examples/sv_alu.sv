// Modern SystemVerilog: a 4-bit ALU using a package (enum + packed struct + function), an interface
// with modports, `unique case` and '0. Needs the slang frontend (Yosys's built-in parser rejects it).
package alu_pkg;
    typedef enum logic [1:0] { ADD = 2'd0, SUB = 2'd1, AND = 2'd2, OR = 2'd3 } op_t;
    typedef struct packed {
        logic zero;
        logic carry;
        logic negative;
    } flags_t;

    function automatic flags_t make_flags(logic [4:0] wide);
        return '{zero: (wide[3:0] == '0), carry: wide[4], negative: wide[3]};
    endfunction
endpackage

interface alu_bus;
    logic [4:0] wide;  // result with carry-out
    modport producer(output wide);
    modport consumer(input wide);
endinterface

module alu_core
    import alu_pkg::*;
(
    input  logic [3:0]    a,
    input  logic [3:0]    b,
    input  op_t           op,
    alu_bus.producer      bus
);
    always_comb begin
        unique case (op)
            ADD: bus.wide = {1'b0, a} + {1'b0, b};
            SUB: bus.wide = {1'b0, a} - {1'b0, b};
            AND: bus.wide = {1'b0, a & b};
            OR:  bus.wide = {1'b0, a | b};
        endcase
    end
endmodule

module sv_alu
    import alu_pkg::*;
(
    input  logic [3:0] a,
    input  logic [3:0] b,
    input  op_t        op,
    output logic [3:0] y,
    output flags_t     flags
);
    alu_bus bus ();
    alu_core core (.a(a), .b(b), .op(op), .bus(bus.producer));

    assign y     = bus.wide[3:0];
    assign flags = make_flags(bus.wide);
endmodule
