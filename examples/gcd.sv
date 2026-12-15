// GCD FSMD: a controller (FSM) driving a datapath (two registers, a comparator, two subtractors).
// Euclid's algorithm by repeated subtraction, 4-bit. Pulse `start` with nonzero a_in and b_in;
// `done` goes high with the answer on `result`, and stays high until `start` is released.
module gcd (
    input  logic       clk,
    input  logic       rst,
    input  logic       start,
    input  logic [3:0] a_in,
    input  logic [3:0] b_in,
    output logic [3:0] result,
    output logic       done
);
    typedef enum logic [1:0] { IDLE = 2'd0, CALC = 2'd1, DONE = 2'd2 } state_t;
    state_t state;
    logic [3:0] a, b;

    always_ff @(posedge clk) begin
        if (rst) begin
            state <= IDLE;
            a     <= 4'd0;
            b     <= 4'd0;
        end else begin
            case (state)
                IDLE: if (start) begin
                    a     <= a_in;
                    b     <= b_in;
                    state <= CALC;
                end
                CALC: if (a == b)     state <= DONE;
                      else if (a > b) a     <= a - b;
                      else            b     <= b - a;
                DONE: if (!start)     state <= IDLE;
                default:              state <= IDLE;
            endcase
        end
    end

    assign result = a;
    assign done   = (state == DONE);
endmodule
