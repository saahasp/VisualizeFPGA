# Roadmap (after MVP)

The MVP is a gate-level netlist that synthesizes in the browser, can be simulated, and can be panned and zoomed.
The items below are in rough priority order. Each one keeps the Yosys JSON netlist as the core data format.

## 1. FPGA physical layer (Lattice iCE40) — Phase 3a done (HX1K / iCEstick)

- **Flow:** add a second Yosys script, `synth_ice40 -json`. It produces `SB_LUT4`, `SB_DFF*` and `SB_CARRY` cells.
  Then run **nextpnr-ice40** via `@yowasp/nextpnr-ice40` in the same worker (`--hx1k`/`--up5k`,
  `--json in.json --write placed.json`, optional `--pcf`). Read the placement (`BEL` attribute per cell) and
  the routing (`ROUTING` attribute per net) from the output JSON.
- **Contracts:** `PlacedDesign` = { device, grid size, cells → (x, y, z), nets → wire segments },
  and a mapping from each iCE40 cell back to the gate-level cells it implements (for linked highlighting).
- **Rendering: semantic zoom**, where each zoom level shows a different amount of detail:
  board (dev board photo/outline with the chip) → chip (die with I/O ring and tile grid, used tiles lit) →
  logic tile (8 LUT+FF pairs, carry chain, local routing) → LUT (4-input truth table from `LUT_INIT`) →
  **explode**: re-synthesize the LUT's function to gates and draw it with the existing gate renderer.
- **Simulation:** simulate the `SB_LUT4`/`SB_DFF` netlist (a LUT is a 16-entry table lookup), so wire values
  on the physical view are live too.
- Risks: nextpnr WASM size and runtime, and drawing routing on large designs (use canvas and level of detail).

## 2. FSM-D view (FSM + datapath) — Phase 4 done, together with the waveform viewer (§5)

Show a design the way it is taught: a **controller** (finite state machine) driving a **datapath**
(registers, adders, muxes), plus the FSM's **state transition diagram**, all live during simulation.

- **Extraction (verified with YoWASP Yosys 0.71 on `traffic_light_fsm`):** a separate analysis run, before
  any gate mapping: `read_verilog -sv; hierarchy -top <top>; proc; opt -nodffe -nosdff; fsm_detect;
fsm_extract; fsm_opt; write_json` (plus `fsm_export -o fsm.kiss2` / `fsm_info` for a text form). It yields
  one `$fsm` cell per state machine: state encoding, reset state, control inputs and outputs, and the full
  transition table. For the traffic light: 3 states, reset = `2'00`, input `rst`, transitions
  GREEN→YELLOW→RED→GREEN.
  - Plain `opt` merges the synchronous reset into an `$sdff` cell, and then **`fsm_detect` finds nothing**.
    `-nosdff` (what `synth` itself uses) is required.
  - State names survive: the state wire carries `enum_value_00 = "\GREEN"` and so on, from `typedef enum`.
    With no enum, show the codes (`2'b01`).
  - Yosys's own FSM recoding (`fsm_recode`, which turned the traffic light one-hot) must stay out of this
    run, so the codes match the source.
- **Control/datapath split:** the `$fsm` cells and their next-state logic are the controller. Everything
  else (the word-level `$add`, `$mux`, `$eq` and `$dff` cells of the same pre-mapping netlist) is the
  datapath. The signals between them are the control signals (FSM outputs) and status signals (FSM inputs).
- **Views:**
  - **State diagram:** states as circles (reset state marked), arcs labeled with input conditions/outputs,
    laid out with ELK. The current state is highlighted live, and the arc just taken animates on `step()`.
  - **FSM-D block diagram:** a controller box, a datapath drawn at word level (registers, ALUs and muxes
    as blocks with bus widths, not gates), and control/status signals between them. Click a datapath
    block to jump to its gates in the gate view.
  - The live state comes from the gate-level simulator: read the state register's bits by net name. This
    needs a code → state-name map for re-encoded FSMs, or the analysis run reusing the source encoding.
- **Contracts to add:** `FsmInfo { name, stateWire, states: { code, name? }[], reset, inputs, outputs,
transitions: { from, to, when, outputs }[] }`, an `FsmdView { controllers: FsmInfo[], datapath:
WordLevelNetlist, controlSignals, statusSignals }`, and an `analyzeDesign(source, top)` engine API.
- **New examples to add:** a GCD or multiply-by-add FSMD (the classic textbook FSM-D), and a vending
  machine or UART-transmitter FSM.
- Risks: designs with no detectable FSM (show "no FSM found" plus the datapath only); multiple FSMs; FSMs
  that Yosys can't extract (state register driven through arithmetic).

## 3. Fuller SystemVerilog support — done (Phase 5; see SPEC.md § Phase 5)

- **yosys-slang is already built into `@yowasp/yosys` 0.71** (`read_slang`). No new download.
- It must run single-threaded in WASM: `read_slang --threads 1 design.sv`. Without `--threads 1` it fails
  with `thread constructor failed: Not supported`.
- Verified: a test design with a `package` (enum + packed struct), an `interface` with modports, a module
  `import`, `unique case` and `'0`, which `read_verilog -sv` rejects, synthesizes fine. All existing
  examples synthesize too, in about the same time (~0.3–0.5 s).
- Errors look the same (`d.sv:2: ERROR: expected expression`), so the error parser keeps working.
- Checked in Phase 5: the iCE40 flow and FSM detection work under slang, but slang loses enum state names
  and can reorder ports. Policy and fixes are in SPEC.md § Phase 5.

## 4. Hierarchy view — done (Phase 6, with source-line linking; see SPEC.md § Phase 6)

- Synthesize without `-flatten` (keep the module hierarchy). Render each submodule instance as a box that can
  be collapsed or expanded. ELK supports nested (compound) nodes. The simulator still runs on a flattened copy;
  the two are linked by `hdlname`/`src` attributes.

## 5. Waveform viewer — basic viewer done in Phase 4 (snapshots: Phase 8 engine; time-travel UI + testbenches: done in Phase 9)

- Record the values of chosen signals at every `step()` and show them as a timing diagram under the circuit.
  Export to VCD. Click a time to jump the circuit view to that cycle (keep snapshots of past states).

## 6. Shareable links — done (Phase 5; short links via a backend still open)

- Compress the source with deflate and base64url it into the URL hash (`#src=...`). Later: optional short links
  through a small backend or a gist. Include the selected example, top module and zoom in the URL.

## Smaller follow-ups

- ~~Lazy-load elkjs~~ — Phase 7 (lazy) and Phase 8 (Web Worker).
- ~~Source-line ↔ gate linking~~ — Phase 6.
- ~~Keep Vite from copying nextpnr's unused chip-database tars into `dist/`~~ — done (Phase 5 setup).
- Faster first visit — done (Phase 7, see SPEC.md § Phase 7). Measured and dropped: a service worker (Cache Storage
  already keeps the big files) and lazy-loading elkjs (the first circuit needs it anyway; no long tasks).
- iCEstick pin constraints (PCF) so ports land on the board's real LEDs/headers in the board view.
- YoWASP's nextpnr package also downloads its icebram/icemulti/icepack/icepll WASM (~1.2 MB) that we never run.
  Checked in Phase 10: they are fetched when the package loads, so skipping them means patching the vendor
  bundle. Not worth the risk yet.
- Big designs — done (Phase 8): no freezes or crashes up to 3504 gates. See SPEC.md § Phase 8.
- Testbenches (`.tb` language; SV `initial` blocks need an event-driven simulator we don't have) + time
  travel in the waveform — done (Phase 9, see SPEC.md § Phase 9).
- Timing: fmax + critical path on the FPGA view, logic depth on the gate view — done (Phase 10, SPEC.md § Phase 10).
- Later ideas: guided lessons (testbenches as automatic grading); iCEstick pins (PCF).

- Examples: `enable_counter` (clock enable vs. gated clock) and the pipelining pair `mult_comb` /
  `mult_pipe` (same 8×8 multiply; on the HX1K about 100 vs. 140 MHz, latency 2 vs. 3 cycles, one result per
  cycle) — done (post-Phase 10). Also an "About" popover with the simulation-model limitations.

## Next (as of 2026-12-15)

See HANDOFF.md § Open items. In short: test with real users first; then guided lessons if the goal is
teaching. Small polish: a resizable Timing panel, the two-clock critical path. Possible: iCE40 UP5K,
bitstream download.
