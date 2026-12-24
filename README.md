# FPGA Visualizer

Write or upload SystemVerilog and watch it become hardware, all in your browser.

**Try it:** https://saahasp.github.io/VisualizeFPGA/

![The GCD example: SystemVerilog on the left, its gates, timing and waveforms on the right](docs/screenshot.png)

Nothing is installed and nothing leaves your computer: the real open-source FPGA tools (Yosys and
nextpnr) run inside the page as WebAssembly.

## What you can do

- **Gates:** see your design as logic gates and flip-flops. Toggle inputs and watch the signals change.
  Step the clock, or let it run. Click a gate to find its line in the code, and the other way round.
  Submodules show up as boxes that you can open and close.
- **FPGA:** see the same design placed and routed on a real chip (the Lattice iCE40-HX1K on the
  iCEstick board). Zoom from the board down to a tile and a single logic cell, and open a lookup
  table to see the gates inside it.
- **FSM-D:** for designs with a state machine, see the controller, the datapath and the state
  diagram, with the current state lit up.
- **Waveforms:** a timing diagram of every signal, recorded as you go.
- **Testbenches:** write short test scripts (`set`, `step`, `check`). See which checks pass, then click a
  result to jump back to that exact moment in time.
- **Timing:** how fast can it run? See the maximum clock speed and light up the slowest path, both on the
  real chip (in nanoseconds, from nextpnr) and in the gates (the longest chain of gates).
- **Share:** "Copy link" puts your design (and testbench) in the URL.

Twelve example designs are built in, from a single AND gate up to a GCD machine and a SystemVerilog ALU.
Two of them are a pipelining experiment: `mult_comb` and `mult_pipe` compute the same 8×8 multiply, one in
a single clock cycle and one split over two. Compare their logic cells, estimated max clock, latency (2 vs. 3
cycles) and throughput (one result per cycle in both). `enable_counter` shows how to pause a register with a
clock enable instead of gating the clock.
The examples open instantly. Your own code compiles in a second or two, once the tools have
downloaded (about 24 MB the first time, then cached by the browser).

## Limits

- Synthesizable SystemVerilog only. A simulation-only `initial` block with delays won't run; use the
  Testbench tab instead.
- One device (iCE40-HX1K, 1280 logic cells). Bigger designs still show as gates; the FPGA view says
  they don't fit.
- Very large designs (thousands of gates) ask before drawing the diagram.

## Limitations / simulation model

The synthesis and placement come from the real tools, but the simulator and the numbers follow a simple
model. The same points are in the app under **About**.

- **Flip-flops start at 0.** Registers without an initial value power up as 0 in the simulator, not unknown
  (x). Real hardware may differ, so a design with a missing or broken reset can look fine here.
- **No Z.** High-impedance (tri-state) values are folded into x. Only 0, 1 and x are simulated.
- **FSM state codes match your source.** The FSM-D analysis turns off Yosys's FSM recoding so state names
  and codes stay as written. A separately optimized build may re-encode states (e.g. one-hot) and differ.
- **Fmax is an estimate.** The max clock is nextpnr's estimate for this one placement on an iCE40-HX1K,
  with automatic pin placement (no PCF pin constraints). Other seeds, pins or devices give other numbers.
- **Step drives recognized clocks only.** A gated clock such as `posedge (clk & en)` isn't driven; use a
  clock enable (see `enable_counter`). Several clocks are pulsed together, not at independent rates.

## Develop

Needs Node 24 or newer (the scripts in `scripts/` are TypeScript run directly by Node).

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # Vitest
npm run build      # typecheck + production build in dist/
npm run lint       # oxlint
```

Pushing to `main` deploys to GitHub Pages (`.github/workflows/`).

How it's put together:

| Folder        | What                                                                    |
| ------------- | ----------------------------------------------------------------------- |
| `src/shared/` | Types and helpers that the engine and the UI share                      |
| `src/engine/` | Synthesis, place & route, simulators, FSM analysis, testbenches, timing |
| `src/ui/`     | React app: editor, gate diagram, chip view, FSM-D, waveforms            |
| `examples/`   | The built-in designs (`.sv`) and their testbenches (`.tb`)              |
| `tests/`      | Precomputed example results (`fixtures/`) and stress designs            |

- [SPEC.md](SPEC.md) is the design document; each phase records what was checked against the real tools.
- [ROADMAP.md](ROADMAP.md) lists what's done and what's next.
- [CLAUDE.md](CLAUDE.md) holds the working rules for the AI engineers who build this, and
  [HANDOFF.md](HANDOFF.md) tells the next lead how to pick the work up.

Built with [Yosys](https://github.com/YosysHQ/yosys), [yosys-slang](https://github.com/povik/yosys-slang),
[nextpnr](https://github.com/YosysHQ/nextpnr) and [Project IceStorm](https://github.com/YosysHQ/icestorm),
via [YoWASP](https://yowasp.org/), plus React, Monaco and ELK.
