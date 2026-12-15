// Vending machine FSM: an item costs 15 cents. Insert one coin per clock: nickel (5) or dime (10).
// `vend` is high for one cycle once 15 cents or more is in; `change` too if 20 cents was inserted.
module vending_machine (
    input  logic clk,
    input  logic rst,
    input  logic nickel,
    input  logic dime,
    output logic vend,
    output logic change
);
    typedef enum logic [2:0] { S0 = 3'd0, S5 = 3'd1, S10 = 3'd2, S15 = 3'd3, S20 = 3'd4 } state_t;
    state_t state, next;

    always_comb begin
        next = state;
        case (state)
            S0:       if (dime) next = S10; else if (nickel) next = S5;
            S5:       if (dime) next = S15; else if (nickel) next = S10;
            S10:      if (dime) next = S20; else if (nickel) next = S15;
            S15, S20: next = S0;
            default:  next = S0;
        endcase
    end

    always_ff @(posedge clk) begin
        if (rst) state <= S0;
        else     state <= next;
    end

    assign vend   = (state == S15) || (state == S20);
    assign change = (state == S20);
endmodule
