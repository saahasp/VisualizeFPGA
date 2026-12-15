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

## 2. Fuller SystemVerilog support

- Use the **yosys-slang** frontend (`read_slang`) if it is available in a YoWASP build. Otherwise consider
  **synlig** (heavier). Keep `read_verilog -sv` as a fallback, chosen per run.
- Clearer error messages, plus a list of the language constructs each frontend supports.

## 3. Hierarchy view

- Synthesize without `-flatten` (keep the module hierarchy). Render each submodule instance as a box that can
  be collapsed or expanded. ELK supports nested (compound) nodes. The simulator still runs on a flattened copy;
  the two are linked by `hdlname`/`src` attributes.

## 4. Waveform viewer

- Record the values of chosen signals at every `step()` and show them as a timing diagram under the circuit.
  Export to VCD. Click a time to jump the circuit view to that cycle (keep snapshots of past states).

## 5. Shareable links

- Compress the source with deflate and base64url it into the URL hash (`#src=...`). Later: optional short links
  through a small backend or a gist. Include the selected example, top module and zoom in the URL.

## Smaller follow-ups

- Lazy-load elkjs (≈1.5 MB of the main bundle) so the first paint is faster.
- Show source-line ↔ gate linking (`src` attributes) when a cell is selected.
- Keep Vite from copying nextpnr's 233 MB of unused chip-database tars into `dist/` (they are never
  downloaded, but they bloat deploys).
- iCEstick pin constraints (PCF) so ports land on the board's real LEDs/headers in the board view.
- YoWASP's nextpnr package also downloads its icebram/icemulti/icepack/icepll WASM (~1.2 MB) that we never run.
