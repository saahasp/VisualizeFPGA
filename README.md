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

Nine example designs are built in, from a single AND gate up to a GCD machine and a SystemVerilog ALU.
The examples open instantly. Your own code compiles in a second or two, once the tools have
downloaded (about 24 MB the first time, then cached by the browser).

## Limits

- Synthesizable SystemVerilog only. A simulation-only `initial` block with delays won't run; use the
  Testbench tab instead.
- One device (iCE40-HX1K, 1280 logic cells). Bigger designs still show as gates; the FPGA view says
  they don't fit.
- Very large designs (thousands of gates) ask before drawing the diagram.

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
