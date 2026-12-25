// "About the simulator": what the simulation and timing numbers do and don't model. Native popover
// (light dismiss + Escape for free); mounted once in the toolbar.
import './AboutSimulator.css'

export const ABOUT_ID = 'about-simulator'

export function AboutSimulator() {
  return (
    <>
      <button
        type="button"
        className="btn about-btn"
        popoverTarget={ABOUT_ID}
        title="What the simulator does and doesn't model"
        aria-label="About the simulator"
      >
        <span className="about-icon" aria-hidden="true">
          ⓘ
        </span>
        <span className="about-text">About</span>
      </button>
      <div id={ABOUT_ID} popover="auto" className="about-pop" role="dialog" aria-label="About the simulator">
        <div className="about-head">
          <h2>About the simulator</h2>
          <button
            type="button"
            className="about-x"
            popoverTarget={ABOUT_ID}
            popoverTargetAction="hide"
            aria-label="Close about dialog"
            title="Close (Esc)"
          >
            ×
          </button>
        </div>
        <div className="about-body">
          <p>
            Your design is synthesized and placed by the real open-source tools (Yosys, nextpnr) running in
            the browser. The simulation and numbers follow a simplified model:
          </p>
          <ul>
            <li>
              <b>Flip-flops start at 0.</b> Registers without an initial value power up as 0, not unknown (x).
              Real hardware may power up differently, so a missing reset can look fine here. Drive your reset
              in testbenches instead of relying on the starting value.
            </li>
            <li>
              <b>No Z.</b> High-impedance (tri-state) values are folded into x (unknown). Only 0, 1 and x are
              simulated.
            </li>
            <li>
              <b>FSM state codes match your source.</b> The FSM-D analysis turns off Yosys's FSM recoding so
              state names and codes match what you wrote. A separately optimized build may re-encode the
              states (e.g. one-hot), giving different codes and cell counts.
            </li>
            <li>
              <b>Fmax is an estimate.</b> The max clock is nextpnr's timing estimate for this one placement on
              an iCE40 HX1K, with automatic pin placement (no pin constraints file). Other seeds, pins or
              devices give different numbers.
            </li>
            <li>
              <b>Step drives recognized clocks only.</b> Use a clock enable (see the enable_counter example);
              a gated clock like <code>posedge (clk &amp; en)</code> isn't driven by Step.
            </li>
          </ul>
        </div>
        <div className="about-foot">
          <button
            type="button"
            className="btn about-close"
            popoverTarget={ABOUT_ID}
            popoverTargetAction="hide"
          >
            Close
          </button>
        </div>
      </div>
    </>
  )
}
