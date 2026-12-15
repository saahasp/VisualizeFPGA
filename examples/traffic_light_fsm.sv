// Traffic light FSM: GREEN -> YELLOW -> RED -> GREEN, one state per clock.
// Synchronous active-high reset to GREEN.
module traffic_light_fsm (
    input  logic clk,
    input  logic rst,
    output logic red,
    output logic yellow,
    output logic green
);
    typedef enum logic [1:0] { GREEN = 2'd0, YELLOW = 2'd1, RED = 2'd2 } state_t;
    state_t state, next;

    always_comb begin
        case (state)
            GREEN:   next = YELLOW;
            YELLOW:  next = RED;
            RED:     next = GREEN;
            default: next = GREEN;
        endcase
    end

    always_ff @(posedge clk) begin
        if (rst) state <= GREEN;
        else     state <= next;
    end

    assign green  = (state == GREEN);
    assign yellow = (state == YELLOW);
    assign red    = (state == RED);
endmodule
