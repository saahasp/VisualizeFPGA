# FPGA Visualizer — Spec

Upload/write a SystemVerilog file → synthesize in the browser → see a zoomable gate-level circuit →
toggle inputs, step the clock, watch wire values change.

## Architecture / data flow

```
 Monaco editor (.sv text)                                  src/ui/app
        │ synthesize(source, top?)
        ▼
 Web Worker ── runYosys(['-p', buildYosysScript(top)])     src/engine/synth
        │ SynthResult { ok, netlist (Yosys JSON), top, log } | { ok:false, errors, log }
        ▼
 createSimulator(netlist, top) ── Simulator                src/engine/sim
        │ setInput / step / reset  →  getWireValues(): Map<BitId, Logic>
        ▼
 <CircuitView netlist top values onEvent/>                 src/ui/render
        │ netlist → ELK graph → layout (cached per netlist) → canvas/SVG draw
        │ RenderEvent { toggleInput | selectCell }
        └──────────────► back to app → simulator.setInput(...) → new values → re-render
```

Layout depends only on the netlist (computed once per synthesis). Values change every step and only recolor.

## Contracts (source of truth: `src/shared/`)

- `src/shared/types.ts` — netlist types, `SynthResult`, `SynthesizeFn`, `Simulator`, `CreateSimulatorFn`,
  `RenderEvent`, `CircuitViewProps`.
- `src/shared/yosys.ts` — `buildYosysScript(top?)`, `ALLOWED_CELLS`, `isAllowedCell`, VFS file names.
- `src/shared/examples.ts` — `EXAMPLES` (name, source text, pre-synthesized fixture netlist).

Expected module exports (implementers must match these names):

| Module                      | Export                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------ |
| `src/engine/synth/index.ts` | `synthesize: SynthesizeFn` (browser, via worker); optional `setSynthProgress(cb: SynthProgress)` |
| `src/engine/sim/index.ts`   | `createSimulator: CreateSimulatorFn`                                                             |
| `src/ui/render/index.ts`    | `CircuitView: React.FC<CircuitViewProps>`                                                        |
| `src/ui/app/index.ts`       | `App: React.FC` (rendered by `src/App.tsx`)                                                      |

## Yosys script (verified with @yowasp/yosys 0.71.1284)

```
read_verilog -sv design.sv
synth -flatten -top <top>          (or -auto-top when no top given)
dfflegalize -cell $_DFF_P_ 01 -cell $_DFF_PP0_ 01 -cell $_DFF_PP1_ 01
abc -g AND,OR,XOR,MUX
opt_clean
write_json out.json
```

Why each step: `synth -flatten` gives one flat module. `dfflegalize` turns every FF flavour (sync reset,
enable, negedge clock, active-low reset) into 3 types by adding NOT/MUX logic. `abc -g AND,OR,XOR,MUX` maps
logic to readable 2-input gates (NAND/NOR omitted on purpose: easier to read). Verified: negedge clocks become
`$_NOT_` + `$_DFF_P_`; `if (en)` becomes `$_MUX_`; active-low async reset becomes `$_NOT_` + `$_DFF_PP0_/PP1_`.

## Allowed cells

| Type         | Pins        | Function                                 |
| ------------ | ----------- | ---------------------------------------- |
| `$_BUF_`     | A → Y       | Y = A (rare, tolerated)                  |
| `$_NOT_`     | A → Y       | Y = ~A                                   |
| `$_AND_`     | A, B → Y    | Y = A & B                                |
| `$_OR_`      | A, B → Y    | Y = A \| B                               |
| `$_XOR_`     | A, B → Y    | Y = A ^ B                                |
| `$_MUX_`     | A, B, S → Y | Y = S ? B : A                            |
| `$_DFF_P_`   | C, D → Q    | Q ← D on rising C                        |
| `$_DFF_PP0_` | C, D, R → Q | async: R=1 ⇒ Q=0, else Q ← D on rising C |
| `$_DFF_PP1_` | C, D, R → Q | async: R=1 ⇒ Q=1, else Q ← D on rising C |

All pins are 1 bit. Anything else (e.g. latches `$_DLATCH_*`, memories) is an error:
synth returns `ok:false` with a message naming the cell, and `createSimulator` throws.

## Netlist facts (Yosys `write_json`)

- `modules[top]` is the design. Nets are integers (`BitId`, ≥ 2); constants appear as strings `"0" "1" "x" "z"`.
- `ports[name].bits` and every bit list are **LSB-first**.
- `netnames` maps names to bits; `hide_name: 1` = auto-generated, don't label it. Use `hide_name: 0` names
  for wire labels (e.g. `count`, `state`).
- Attribute values are strings; ints are binary strings (`"00…01"`). FF power-up value is the `init`
  attribute on the netname of the Q bit (binary string, LSB last; `x` = none).
- FSMs may be re-encoded (traffic_light_fsm becomes one-hot, 3 FFs). Its all-zero power-up state is
  not a valid one-hot state, so assert `rst` and step once before checking outputs.

## Simulation semantics

- Values: `0 | 1 | 'x'`. `'z'` constants and undriven nets read as `'x'`.
- x-propagation is pessimistic but exact for controlling values: `0 & x = 0`, `1 | x = 1`, `x ^ _ = x`,
  `MUX` with `S = x` gives `A` if `A == B` else `x`.
- Power-up / `reset()`: FFs = `init` if present else **0** (iCE40 behaviour); inputs = 0.
- `step()`: every clock bit (`PortInfo.clockBits`; other bits of the port are left alone) → 1 (settle), → 0 (settle). FFs sample D on rising C, all at once
  (non-blocking semantics). Async R is level-sensitive.
- Combinational loops: settle with an iteration cap; nets still changing get `'x'`.
- A clock is any top-level input that (directly) drives a FF `C` pin. With `dfflegalize`, a negedge
  clock reaches `C` through a `$_NOT_`; treat inputs reaching `C` through `$_NOT_`/`$_BUF_` as clocks too.
  Clocks are tracked per bit. FFs whose clock comes from logic (gated clock `posedge (clk & en)`) are not
  clocked by `step()`; `Simulator.unclockedFlops` counts them so the UI can say so.

## Errors

Yosys errors look like `design.sv:2: ERROR: syntax error, unexpected ';'` (with ANSI color codes in the
raw output). Strip ANSI, parse `design.sv:<line>:` into `SynthError.line`. Yosys exits via a thrown
`Exit` (code ≠ 0); catch it and return `ok:false`.

## YoWASP notes

- API: `runYosys(args, filesTree, { stdout, stderr, fetchProgress, decodeASCII })` → output `Tree`
  (`out['out.json']` is a string). Throws `Exit` with `.code` on failure.
- First run downloads ~85 MB of WASM/resources (`fetchProgress` reports it). Run in a Web Worker; reuse the
  worker between runs. In Node (tests, fixture script) it loads from `node_modules` directly.
- Use the `release` dist-tag version (pinned 0.71.1284); `latest` is a dev build.
- Supported SV subset is Yosys's built-in parser: `logic`, `always_ff`, `always_comb`, `typedef enum` OK.
  Interfaces, packages, classes are not.

## Fixtures

`tests/fixtures/<name>.json` = output of the script above for `examples/<name>.sv`. Regenerate with
`npm run fixtures` whenever `buildYosysScript` or an example changes.

## Integration notes (Phase 2)

- Vite must not pre-bundle **any** `@yowasp/*` package (`optimizeDeps.exclude` in `vite.config.ts`; currently
  `@yowasp/yosys` and `@yowasp/nextpnr-ice40`). Pre-bundling
  breaks the package's `import.meta.url` asset lookup, and the worker fails with a MIME-type error in dev.
- Run Yosys with `-q -l yosys.log`. Without `-q`, ABC's console output crashes the WASM build
  (`WebAssembly.Exception`). The full log is read back from the virtual file instead.
- Yosys may emit `$scopeinfo` metadata cells; synth drops them before the allowed-cell check.
- The UI gets its engine from one file, `src/ui/app/engine.ts`.
- `src/engine/synth/cachedFetch.ts` wraps `fetch` inside the worker (imported before `@yowasp/yosys`, which
  captures `fetch` at load) and stores the `.wasm`/`.tar` assets in Cache Storage (`yowasp-assets-v1`),
  production builds only. Older hashed copies of the same file are pruned.
- Monaco is imported piecemeal (`src/ui/app/monacoSetup.ts`: `editor.api.js` + selected contribs +
  the SystemVerilog grammar), not `monaco-editor`'s main entry. Note the package's `exports` map adds
  `.js` to every subpath, so CSS can't be imported directly; use `features/codicon/register.js`.

## Phase 3a — iCE40 physical layer

Same design, second view: the design placed and routed on a real **Lattice iCE40-HX1K (TQ144, iCEstick
board)**, with semantic zoom board → chip → tile → logic cell → "explode" a LUT into gates.

### Data flow

```
source ──► runYosys(buildIce40YosysScript(top))         src/engine/pnr  (same worker as synth)
        ──► synth_ice40.json
        ──► runNextpnrIce40(buildNextpnrArgs())  ──► placed.json
        ──► parsePlacedDesign(placed, top)  ──► PnrResult { ok, design: PlacedDesign, log }
design ──► createIce40Simulator(design)  ──► Simulator (placed-netlist BitIds)  src/engine/sim
design + values ──► <ChipView design values explodeLut onEvent/>                src/ui/chip
```

The app runs **both** simulators in lockstep (the same setInput/step/reset goes to both), so the gate view
and the chip view always show the same state.

### Contracts (in `src/shared/`)

- `ice40.ts`: `ICE40_DEVICE`, `ICE40_GRID`, `tileKind(x,y)`, `LCS_PER_TILE`, `ICE40_CELLS`,
  `buildIce40YosysScript`, `buildNextpnrArgs`, `lutBit`, `lutInitToVerilog`.
- `placed.ts`: `parsePlacedDesign`, `parseBel`, `parseRouting` (shared by engine, tests, fixtures).
- `types.ts`: `PlacedDesign`, `PlacedCell`, `PlacedNet`, `RouteSegment`, `Bel`, `PnrResult`,
  `PlaceAndRouteFn`, `CreateIce40SimulatorFn`, `ChipViewProps`. Netlist types are now generic
  (`YosysNetlist<T>`, default = gate-level cells).
- `examples.ts`: each example now also has `placed: PlacedDesign` (from `tests/fixtures/ice40/`).

| Module                    | Export                                                                  |
| ------------------------- | ----------------------------------------------------------------------- |
| `src/engine/pnr/index.ts` | `placeAndRoute: PlaceAndRouteFn`, optional `setPnrProgress(cb)`         |
| `src/engine/sim/index.ts` | `createIce40Simulator: CreateIce40SimulatorFn` (plus `createSimulator`) |
| `src/ui/chip/index.ts`    | `ChipView: React.FC<ChipViewProps>`                                     |

### Verified facts (nextpnr-ice40 0.11.825)

- Place & route of every example takes ~0.1–0.2 s in Node after load. **Never pass `--routed-svg`**:
  it alone takes ~155 s.
- Placed netlist: one module named `top`. Cell types only `ICESTORM_LC`, `SB_IO`, `SB_GB`. Placement in
  attribute `NEXTPNR_BEL` = `X<x>/Y<y>/<slot>` (`lc0`–`lc7`, `io0`/`io1`, `gb`). Routing in the net
  attribute `ROUTING` = `wire;pip;strength;` repeated; wire/pip names are prefixed `X<x>/Y<y>/`; the
  source wire has an empty pip. `ports` keeps the user's port names (bits = the package-pin nets).
- Grid: x 0..13, y 0..17, I/O ring on the edges, empty corners, block-RAM columns x = 3 and 10.
- `SB_IO`: `PIN_TYPE` low 2 bits `01` = simple input (`D_IN_0 = PACKAGE_PIN`); output mode in bits 5:2
  (`0110` = simple output, `PACKAGE_PIN = D_OUT_0`). `SB_GB`: `GLOBAL_BUFFER_OUTPUT = USER_SIGNAL_TO_GLOBAL_BUFFER`.
- `ICESTORM_LC` (params are strings): LUT output = `lutBit(LUT_INIT, I0, I1, I2, I3)`.
  `CARRY_ENABLE=1` ⇒ `COUT = I1·I2 + (I1+I2)·CI`, where `CI = CIN_SET` if `CIN_CONST=1` else the `CIN`
  net. `DFF_ENABLE=1` ⇒ `O = Q`, else `O = LUT output`. `LO` = LUT output. The FF clocks on rising `CLK`
  (falling if `NEG_CLK=1`), only when `CEN` = 1 (unconnected `CEN` = 1). `SR` = 1 forces Q to `SET_NORESET`
  (async if `ASYNC_SR=1`, else at the clock edge). Unconnected data inputs read 0. Power-up Q = 0.
  **These semantics are the lead's reading; the equivalence test against the gate-level simulator is
  the authority. If it disagrees, fix the simulator and report the corrected rule.**
- LUT explode: `lutInitToVerilog(init)` + the normal gate-level `synthesize(src, 'lut4')` is verified to
  match `lutBit` on all 16 inputs.

### Browser download: slim chip database

YoWASP's nextpnr fetches `nextpnr-ice40-resources.{0..4}.tar` (233 MB: chip databases for every iCE40).
We only need `ice40/chipdb-1k.bin`. `npm run chipdb` (run automatically before dev/build/test) writes
`public/nextpnr/ice40-1k.tar` (17.9 MB, ~5.5 MB gzipped), served at `${BASE_URL}nextpnr/ice40-1k.tar`.
In the worker, wrap `fetch` (like `cachedFetch.ts`, before `@yowasp/nextpnr-ice40` is imported):
`…resources.0.tar` ⇒ fetch the slim tar instead; `…resources.{1-4}.tar` ⇒ an empty `Response`. Verified
in Node: nextpnr runs correctly with exactly that substitution. The tar must be copied byte-for-byte from
YoWASP's archive (its parser rejects the `dir/` names that macOS `tar` writes). Progress reported by
YoWASP uses the 233 MB total; report progress against the real bytes instead.

### Fixtures

`npm run fixtures` now also writes `tests/fixtures/ice40/<name>.placed.json` (raw nextpnr output, seed 1).

### Integration notes (Phase 3a)

- One worker runs both flows (`src/engine/synth/client.ts` + `protocol.ts` carry a request `kind` and
  per-tool progress). nextpnr's JS is loaded lazily on the first place-and-route.
- `src/engine/pnr/slimChipdb.ts` does the fetch substitution; the slim tar URL is versioned
  (`?v=<nextpnr version>`) and cached by `cachedFetch.ts`. Verified in the browser: Cache Storage holds
  `ice40-1k.tar` (17.9 MB) and none of the 52 MB resource tars.
- Both simulators share `src/engine/sim/kernel.ts`. The iCE40 cell models follow Yosys's
  `ice40/cells_sim.v`; equivalence with the gate-level simulator is tested (300 seeded actions per example).
- The UI gets everything from `src/ui/app/engine.ts`; the app drives both simulators in lockstep.

## Phase 4 — FSM-D view and waveforms

Show each design as **controller (FSM) + datapath**, with a live **state transition diagram**, and a
**waveform viewer** recording every signal over time.

### Data flow

```
source ──► runYosys(buildAnalysisScript(top)) ──► analysis.json (word-level + $fsm cells)   src/engine/analysis
        ──► parseFsms(netlist, top) ──► AnalysisResult { analysis: DesignAnalysis }        (same worker)
gate sim values ──► currentStateIndex(fsm, gateNetlist, top, values) ──► live state
gate sim ──► createTraceRecorder(sim, netlist, top).sample() after every action ──► Trace  src/engine/trace
analysis + values ──► <FsmdView/>   (src/ui/fsmd)        trace + fsms ──► <WaveformView/>  (src/ui/wave)
```

### Contracts (in `src/shared/`)

- `fsm.ts`: `buildAnalysisScript`, `ANALYSIS_FILE`, `parseFsms`, `currentStateIndex`.
- `types.ts`: `FsmSignal`, `FsmState`, `FsmTransition`, `FsmInfo`, `DesignAnalysis`, `AnalysisResult`,
  `AnalyzeDesignFn`, `TraceSignal`, `TraceSample`, `Trace`, `TraceRecorder`, `CreateTraceRecorderFn`,
  `FsmdViewProps`, `WaveformViewProps`. Also `PlacedDesign.portOrder` (new, see below).
- `examples.ts`: each example now has `analysis: DesignAnalysis`. New examples `vending_machine` (FSM) and
  `gcd` (classic FSM-D: controller + registers/comparator/subtractors). Examples are loaded with
  `import.meta.glob`; to add one, drop `<name>.sv` in `examples/`, add it to `ORDER`, run `npm run fixtures`.

| Module                         | Export                                                           |
| ------------------------------ | ---------------------------------------------------------------- |
| `src/engine/analysis/index.ts` | `analyzeDesign: AnalyzeDesignFn`                                 |
| `src/engine/trace/index.ts`    | `createTraceRecorder: CreateTraceRecorderFn`                     |
| `src/ui/fsmd/index.ts`         | `FsmdView: React.FC<FsmdViewProps>` (state diagram + FSM-D view) |
| `src/ui/wave/index.ts`         | `WaveformView: React.FC<WaveformViewProps>`                      |

### Verified facts (Yosys 0.71)

- `buildAnalysisScript` finds exactly one FSM in `traffic_light_fsm`, `vending_machine` and `gcd`, and none
  in the other examples. **`opt -nodffe -nosdff` is required**: plain `opt` folds the synchronous reset
  into `$sdff` and `fsm_detect` then finds nothing.
- The `$fsm` cell holds everything: `STATE_TABLE`, `TRANS_TABLE`, `STATE_RST`, `NAME` (state register),
  and `CTRL_IN` (status signals) / `CTRL_OUT` (control signals) connections. Enum names are on the cell as
  `enum_value_<code>` attributes. The extraction removes the state wire from the analysis netlist.
- Table encoding (decoded by `parseFsms`; matches `fsm_info` on all 28 transitions of the three FSMs):
  fixed-width entries, **entry 0 last** in the MSB-first string; a transition is
  `state_in | ctrl_in | state_out | ctrl_out`, each MSB-first.
- **Same state encoding in every view.** The gate-level script now uses `synth -nofsm`, and the iCE40 script
  tags every wire `fsm_encoding "none"` (synth_ice40 has no `-nofsm`). Both keep the source's binary codes,
  so `currentStateIndex` can read the `state` netname from the gate-level sim, and the chip powers up in the
  same state as the gate view. (Before this, both re-encoded the traffic light as one-hot.)
- `CTRL_OUT` can include internal nets (e.g. `$procmux…_CMP`, which select datapath muxes). Those are the
  control signals into the datapath. `FsmSignal.label` names them by driver type + source line.

### Other contract change (Phase 4 setup)

- `PlacedDesign.portOrder`: the user's ports in declaration order, from the synth_ice40 netlist. The iCE40
  simulator's old guess from `src` positions failed on the new examples (nextpnr drops those attributes).
  `parsePlacedDesign(raw, top, portOrder)` sets it; `pnrCore` passes the synth netlist's port order.

### Live state and waveforms

- The state diagram highlights `currentStateIndex(...)` and animates the transition taken since
  `previousValues`. Find the arc to animate by matching (previous state, current state) and the inputs.
- The recorder samples after **every** action (setInput, step, reset), so input changes between clock
  edges appear. The x-axis is the sample index, labeled with the cycle.

### Integration notes (Phase 4)

- `analyzeDesign` runs in the shared engine worker (request kind `analysis`); the UI runs it after every
  successful synthesize, alongside place & route. Errors are tagged `[FSM-D]` and never block other views.
- FSM semantics are tested against simulation (`src/engine/analysis/fsmSemantics.test.ts`): 1000 random
  actions per FSM example; internal status bits (e.g. gcd's `$eq`) are evaluated from their word-level
  driver cells; every next state is predicted, none undecidable, and every arc is exercised.
- The recorder samples after every action; the waveform shows ports first, then named wires (`a`, `b`,
  `state` with enum names). Verified in dev and production builds on all seven examples.

## Phase 5 — full SystemVerilog (slang) and going online

### Frontend policy

Two Yosys frontends: `read_slang --threads 1 design.sv` (default; full SV: packages, structs, interfaces,
`import`, `unique case`) and `read_verilog -sv design.sv` (legacy). `readCommand(frontend)` in
`src/shared/yosys.ts` builds either. Every flow takes `opts?: FlowOptions` (`frontend: 'auto' | 'slang' |
'verilog'`, default `'auto'`):

| Flow                    | `auto` order        | Why                                                  |
| ----------------------- | ------------------- | ---------------------------------------------------- |
| Gates (`synthesize`)    | slang, then verilog | slang parses far more SV                             |
| iCE40 (`placeAndRoute`) | slang, then verilog | same                                                 |
| FSM-D (`analyzeDesign`) | verilog, then slang | read_verilog keeps enum state names (`enum_value_*`) |

- If the first frontend fails and the fallback succeeds: `ok: true`, `frontend` = the one used, `warnings` =
  the first frontend's errors. If both fail: `ok: false` with the **first** frontend's errors.
- An explicit `'slang'`/`'verilog'` runs only that frontend (no fallback).
- Every output netlist goes through `sortPortsBySource(mod)`: slang can move struct/enum-typed ports to the end;
  this restores declaration order using each port netname's `src` (`design.sv:LINE.COL`).

### Verified facts (yosys-slang in @yowasp/yosys 0.71)

- Without `--threads 1`: `thread constructor failed: Not supported`.
- Errors: `design.sv:2: ERROR: expected ';'` then a line-less `ERROR: Design elaboration failed`. The missing
  `;` is reported on the line of the statement (read_verilog reported the next line).
- No enum names (no `enum_value_*` attributes); state nets keep `hdlname`/`src`. FSM detection still works.
- New example `examples/sv_alu.sv` (package + enum + packed struct + interface/modports + `unique case`):
  read_verilog fails at line 12; slang gives 71 gates / 29 iCE40 logic cells.

### Shareable links

URL hash, read on startup, written by a "Copy link" button:

- `#example=<name>` — load a built-in example.
- `#v1/<base64url(deflate-raw(UTF-8 JSON))>` — JSON `{ src: string, top?: string, view?: 'gates' | 'fpga' |
'fsmd', frontend?: 'auto' | 'slang' | 'verilog' }`. Compressed with the browser's `CompressionStream`.
  Unknown/corrupt hash → ignore it and show the default example with a small notice.

### Deploy

- GitHub Pages, https://saahasp.github.io/VisualizeFPGA/, by `.github/workflows/deploy.yml` on every push to
  `main` (runs `npm test`, then `npm run build` with `BASE_PATH=/VisualizeFPGA/`).
- `vite.config.ts`: `base` comes from `BASE_PATH` (default `/`). All runtime URLs must use
  `import.meta.env.BASE_URL` (never a leading `/`). Check locally with
  `npx vite preview --base /VisualizeFPGA/` and open http://localhost:4173/VisualizeFPGA/.
- The `skip-nextpnr-resources` Vite plugin stops Vite from copying nextpnr's 229 MB of resource tars into
  `dist` (we serve the slim chipdb instead). `dist` is ~109 MB; the largest file (yosys.core.wasm, 71 MB) is
  under the Pages 100 MB per-file limit.

### Integration notes (Phase 5)

- Engine: one helper, `src/engine/synth/frontend.ts` (`frontendOrder`, `withFrontends`), used by all three
  flows. Only parse/elaboration failures trigger the fallback; later failures (no top, placement) are final.
- UI: `src/ui/app/shareLink.ts`; the parser setting is stored in localStorage (`fpga-visualizer.frontend`)
  and in `#v1` links. The badge shows the gate flow's parser (tooltip: every flow; yellow = fallback used).
  Lead fix: the badge is hidden when the latest synthesis failed (it used to read "parsed").
- Verified (dev + Pages-style preview under `/VisualizeFPGA/`): `#example=` and copied `#v1` links restore
  source, tab and parser; Legacy on sv_alu fails at line 12; Auto on sv_alu: FSM-D falls back to slang with
  a warning; traffic_light keeps state names under Auto.

## Phase 6 — hierarchy view and source-line linking

### Data flow

`synthesize` → flat gate netlist (same simulator as before) **plus** `SynthResult.hierarchy`
(`HierarchyNode` tree, `src/shared/hierarchy.ts`). Every gate carries `scopename` (instance path; absent =
top) and usually `src` (source span). The UI groups gates into collapsible instance boxes and links gates ↔
editor lines. No change to the iCE40 or FSM-D flows.

### New gate-level script (`buildYosysScript`)

`read_slang --threads 1 --best-effort-hierarchy design.sv` (or `read_verilog -sv`); `synth -nofsm -noabc`
(no `-flatten`); `dfflegalize …`; `opt_clean`; `flatten -scopename`; `opt_clean`; `write_json`.

- **No ABC by default** (`GateMapping = 'direct'`). ABC drops `src` from every gate (0% linked); Yosys's own
  mapping keeps it on 60–100% of gates (the rest come from flip-flop legalization). Gate counts on the
  examples: counter4 19→14, traffic_light 12→15, vending 34→48, gcd 94→115, sv_alu 71→80, others equal.
- Direct mapping can emit **`$_XNOR_`** (from `~^`), now in `ALLOWED_CELLS`. If any other disallowed type
  remains, rerun with `mapping = 'abc'` (old behaviour, no src) — same policy in `scripts/gen-fixtures.ts`.
- Nothing that re-merges flip-flops may run after `dfflegalize` (a plain `opt` brings back `$_SDFF_*`).

### Verified facts (Yosys 0.71 / yosys-slang)

- slang flattens during elaboration unless `--keep-hierarchy` (documented "may crash") or
  `--best-effort-hierarchy` is given; both gave identical results on our designs. slang makes one module per
  instance (`fa$ripple_adder4.bit_slice[0].u_fa`); read_verilog shares one (`fa`, or `$paramod\fa\W=4`).
- `flatten -scopename` sets `scopename` on flattened cells and nets (e.g. `bit_slice[0].u_fa`) and leaves one
  `$scopeinfo` cell per instance: cell name = path; attributes `module`, `cell_src` (instantiation),
  `module_src` (definition), `hdlname` (slang: space-separated path).
- Generate blocks (`bit_slice[0]`) are not instances; a cell's scope is its nearest instance ancestor.
- `src` format: `design.sv:L.C-L.C`, sometimes only `design.sv:L.C`, several joined by `|`.
- Interface ports become plain bus ports on the instance (`bus.wide`).

### Contracts (in `src/shared/`)

- `hierarchy.ts`: `SourceRange`, `HierarchyNode`, `parseSrc`, `srcLines`, `baseModuleName`,
  `buildHierarchy(netlist, top)` (needs the `$scopeinfo` cells), `stripMetadataCells`, `flattenHierarchy`.
- `types.ts`: `SynthResult.ok.hierarchy?: HierarchyNode` (always set by `synthesize`).
- `yosys.ts`: `GateMapping`, `buildYosysScript(top?, frontend?, mapping?)`, `$_XNOR_` in `ALLOWED_CELLS`.
- `examples.ts`: `Example.hierarchy` (from `tests/fixtures/hierarchy/<name>.json`). New example
  `ripple_adder4` (4 `fa` instances in a generate loop).
- Lead stopgap so the live site never breaks: `$_XNOR_` is evaluated by `src/engine/sim/simulator.ts` and
  `src/ui/chip/explode.ts`, and drawn (XOR + bubble) by `src/ui/render/Symbols.tsx`
  (test: `src/engine/sim/xnor.test.ts`).

### Integration notes (Phase 6)

- Engine: `synthCore` returns `hierarchy` (built before `$scopeinfo` is stripped) and falls back from
  `direct` to `abc` mapping when a disallowed cell remains; XNOR is in the sim's 2-input gate table.
- UI: instance boxes (`data-box`) with collapse/expand (single box or all), collapsed blocks keep live values;
  gate ↔ editor line highlighting (`cv-lit` / `cv-dim`); waveform groups signals by instance; collapsed
  instances are saved in `#v1` links. Flat designs show no boxes and no expand/collapse buttons.
- Known Yosys limitation: identical logic used on two lines is built once (`opt_merge`) and keeps only one
  `src`. In `fa`, `a ^ b` serves both line 9 and line 10 but is tagged line 10, so line 9 lights one XOR
  per instance, not two.
- Verified (Pages-style preview + dev): ripple_adder4 boxes, 15+1 = 0 carry 1 with all boxes collapsed,
  gate → line 10 and line 9 → the XORs of all 4 instances; sv_alu `core : alu_core` box and a collapsed
  state restored from a copied link; counter4 unchanged; a `~^` design draws XNOR and simulates
  correctly; ripple_adder4 places at 11 logic cells.

## Phase 7 — faster first visit

### Measurements (Dec 2026, production build)

| What                                         | Size on disk | Sent by GitHub Pages (gzip) |
| -------------------------------------------- | ------------ | --------------------------- |
| `yosys.core.wasm` + resources (gates, FSM-D) | 75 + 10 MB   | 17.5 + 0.9 MB               |
| nextpnr WASM + slim chipdb (FPGA view)       | 2.3 + 17 MB  | ~0.6 + 5.3 MB               |
| App JS (`index` + lazy `EditorPane`)         | 2.2 + 3.4 MB | 0.6 + 0.86 MB               |

- Pages gzips everything (`content-encoding: gzip`, `cache-control: max-age=600`). The UI text "~85 MB" is
  wrong: the one-time download is ~18 MB (gates) plus ~6 MB more for the FPGA view.
- YoWASP's progress counts unpacked bytes against its unpacked `totalSize`, so percentages stay correct
  with gzip. WASM is compiled with `WebAssembly.compileStreaming`.
- The page shell paints at ~0.1 s; no long main-thread tasks (one of 51 ms). **The bottleneck:** even an
  unedited example shows no circuit until Yosys has downloaded, compiled and run (≈7 s at 20 Mbit/s,
  ≈30 s at 5 Mbit/s, plus compile), because the UI only sets the design from a synthesize result.
- Return visits already skip the downloads: `src/engine/synth/cachedFetch.ts` keeps `.wasm`/`.tar` in
  Cache Storage (production only).

### Plan

1. **Instant examples.** For an unedited example with default options, show the bundled results at once
   (`matchExample` + `precomputedResults`, `src/shared/precomputed.ts`): gates, simulator, waveform, FPGA
   view and FSM-D, with no tool run. Results carry `precomputed: true`.
2. **Warm up in the background.** After the first paint, `preload('yosys')` (`PreloadFn` in `types.ts`)
   downloads and compiles Yosys without running a design, so editing is fast when the visitor starts typing.
   nextpnr is preloaded when the FPGA view is first opened for a non-example design (or once idle).
3. **Honest status.** A small non-blocking "synthesizer: downloading 42% / ready" indicator; correct sizes.

### Contracts (in `src/shared/`)

- `types.ts`: `FrontendInfo.precomputed?`, `EngineTool`, `PreloadFn`, `FlowMeta`, `ExampleMeta`.
- `precomputed.ts`: `matchExample(examples, source, top?, opts?)` (identical source, top absent or equal,
  frontend absent or 'auto'), `precomputedResults(ex)` (fresh copies; `log` = `PRECOMPUTED_LOG`).
- `examples.ts`: `Example.meta` from `tests/fixtures/meta.json` — each flow's frontend and warnings, taken
  by `scripts/gen-fixtures.ts` from the engine cores with default options (so sv_alu's FSM-D fallback
  warning is kept). The generator also checks that the engine's cell count matches the fixture.
- Fixture generation is deterministic (regenerating changes nothing).
- `tsconfig.node.json` gains the `DOM` lib (WebAssembly types for the engine cores used by the generator).

### Integration notes (Phase 7)

- Engine: `preload` (`src/engine/synth/index.ts`) loads a tool in the worker without running a design; a
  failed preload is reported and retried by the next real run.
- UI: unedited examples with default options are shown from `precomputedResults` (badge tooltip says
  "precomputed example"); editing, a link with other source, or a non-Auto parser switches to real runs, and
  going back to Auto on an unedited example returns to the precomputed results. Status line
  "Synthesizer: downloading N% / ready / download failed (retries on next run)". Yosys preloads at idle.
- Extra (Engineer B): ELK is lazy-loaded, and each example's gate layout is precomputed in
  `src/ui/render/precomputed/<name>.json` (generated; Prettier-ignored; stale-checked by
  `exampleLayouts.test.ts`, rewritten with `UPDATE_LAYOUTS=1`). Main JS: 600 → 155 KB gzip.
- Verified in a Pages-style production preview:
  - With Yosys, nextpnr and the chip database deliberately broken in Cache Storage, gcd showed its circuit
    at 71 ms, computed gcd(12,8) = 4, and the FPGA view (37 LCs) and FSM-D (IDLE/CALC/DONE) worked. So an
    example needs no WASM at all.
  - Cold cache: circuit at 61 ms; Yosys downloaded and compiled in the background, ready at 1.5 s
    (local server; on the real site, add ~18 MB of download).
  - Parser → slang: real run in 221 ms; back to Auto: precomputed again. An edited counter (count += 3)
    from a `#v1` link runs for real (12 after 4 steps).
- Verified in dev: instant example, preload to ready, a real XNOR design from a link; no console errors.

## Phase 8 — big designs (and simulator snapshots)

### Findings (production build; details in `tests/stress/README.md`)

- The gate view does not scale: `elk.bundled.js` runs ELK on the **main thread**, and the layered
  `NETWORK_SIMPLEX` node placement is slow and deeply recursive. cpu8 (157 gates) and mult8 (348) froze the
  page for 5–7 s; mult16 (1534) failed with "Maximum call stack size exceeded" (the simulator still worked).
- `BRANDES_KOEPF` placement (+ `elk.layered.thoroughness: 1` for big graphs) is 15–40× faster and does not
  overflow: mult16 0.9 s, mult24 (3504 gates) 1.8 s in Node.
- Everything else is fine at this size: synthesis <0.6 s, P&R of mult16 1.6 s, the FPGA and FSM-D views,
  and the simulator (<0.2 ms per input change).

### Targets

- No main-thread task over 100 ms while laying out or drawing any `tests/stress` design (ELK in a Web
  Worker: `elkjs/lib/elk-worker.min.js` via `workerFactory`); a new design cancels a running layout.
- Layout time: ≤1 s up to ~500 gates, ≤3 s for mult24. Pan/zoom stays smooth on mult24.
- Small designs keep their look (examples' precomputed layouts may be regenerated, but must stay tidy).
- Above a size limit, ask before drawing ("Large design: N gates — draw the diagram?"); the simulator,
  waveform, FPGA and FSM-D views work regardless.

### Contracts (in `src/shared/types.ts`)

- `Simulator.snapshot?()` / `restore?(s)` and `SimSnapshot` (opaque, has `cycle`): full state, cheap to
  keep one per step. `TraceRecorder.snapshotAt?(index)` / `truncate?(index)` for rewinding. Optional in the
  type only (so older mocks compile); the engine always implements them. Groundwork for Phase 9 time
  travel and testbenches; no UI for them in Phase 8.

### Integration notes (Phase 8)

- UI: ELK runs in a Web Worker (`elkjs/lib/elk-worker.min.js`; stale layouts are cancelled). Options by
  size: `BRANDES_KOEPF` placement above 100 nodes, `thoroughness 1` above 600. A size guard asks before
  drawing large designs ("Large design: N gates — draw the diagram?"); nodes are drawn in chunks with a
  "Laying out…" status. Only gcd's precomputed layout changed (it is just over 100 nodes).
- Engine: `snapshot`/`restore` in both simulators and `snapshotAt`/`truncate` in the trace recorder
  (no UI yet; Phase 9).
- Verified: numbers in `tests/stress/README.md` (no long tasks for any stress design, mult16 and mult24
  draw fully, mult24 computes correctly). mult24 does not fit the HX1K and the FPGA view says so
  ("no BELs remaining"). Dev mode: the ELK worker loads and mult8 draws fully, no console warnings.
- Not verified: actual frame rate while panning/zooming mult24 (headless test browser, animation
  frames throttled to 1/s). Main-thread cost per zoom step is 0–5 ms.

## Phase 9 — testbenches and time travel

Why not SystemVerilog testbenches: `initial` blocks with delays need an event-driven simulator, and our
toolchain (Yosys + our gate-level simulator) has none. A small line-based language runs on the existing
`Simulator`, so results match what the circuit view shows.

### Testbench language (`.tb`)

```
# comment (also //), to end of line; ';' separates commands on one line
set <input> = <value>                    drive an input port and settle
step [n]                                 n clock cycles (default 1), every clock input (Simulator.step)
reset                                    power-up state (Simulator.reset): flip-flops 0/init, inputs 0
check <port> == <value> ["message"]      compare a port's current value ('!=' also allowed)
expect ...                               same as check
```

- `<port>`: a top-level port name, exactly as in the design. Unknown name → error listing the ports;
  `set` on an output → error. `check` works on inputs and outputs.
- `<value>`: decimal `12`, negative `-3` (two's complement at the port width), `0x0C`, `0b1100`, or sized
  Verilog `4'b1100` / `4'hC` / `4'd12`; `_` allowed between digits; `x` = all bits x. In checks, binary and
  hex digits may be `x` (must be x) or `?` (don't care), e.g. `3'b?0?`. Values narrower than the port are
  zero-extended; a value that does not fit → error. Keywords are lowercase; port names are case-sensitive.
- Compare: `==` passes when every non-`?` bit equals the actual bit (x only matches x); `!=` is its
  negation.
- Run (`RunTestbenchFn`): clear the recorder, `sim.reset()`, sample; after every set/step/reset take a
  sample; a check reads the latest sample (records `sample` and `cycle`). More than `MAX_TB_CYCLES` total
  cycles → error at that line. Parse errors: report all of them, run nothing. Never throws for user errors.
- Every example has `examples/<name>.tb` (`Example.testbench`); all checks pass (75 at Phase 9, 96 now; lead-verified with a
  scratch runner before handing off).

### Time travel

- `TraceRecorder.snapshotAt(i)` + `Simulator.restore` (Phase 8) jump to any sample. Clicking the waveform
  (or a check result) views that moment: circuit, inputs, outputs and FSM-D state show the past; the
  waveform cursor marks it. "Back to live" returns to the last sample. Changing an input or stepping
  while viewing the past continues from there: `truncate(i)` drops the later samples (the UI says so).
- A testbench run replaces the trace; afterwards the circuit shows the final state, and each check is a
  marker on the waveform (green pass / red fail) that jumps to its sample.

### Share links

`#v1` JSON gains `tb?: string` (the testbench text, only when it differs from the example's default).
Old links without it keep working.

### Contracts (in `src/shared/`)

- `types.ts`: `TbBit`, `TbCommand`, `TbError`, `TbParseResult`, `ParseTestbenchFn`, `TbCheck`,
  `TestbenchResult`, `RunTestbenchFn`, `MAX_TB_CYCLES` (first runtime export in types.ts).
- `examples.ts`: `Example.testbench` (from `examples/<name>.tb`).
- New engine folder `src/engine/testbench/` (Engineer A): `parseTestbench`, `runTestbench` in `index.ts`.

### Integration notes (Phase 9)

- Engine: `src/engine/testbench/` (`parse.ts`, `run.ts`) runs a `.tb` on the existing `Simulator` +
  `TraceRecorder`; each check records its sample index so the UI can jump to it.
- UI: Testbench tab (Monaco, ✓/✗ gutter marks, tab badge), results list, waveform check markers, time travel
  (click a result or the waveform → "Viewing cycle N" banner; Step/inputs continue from there and drop later
  samples; "Back to live"). After the trace changes, old result rows only jump to their line.
- Lead: `src/ui/app/engine.ts` now imports the engine directly (the glob/stub seam is gone). B's reference runner
  stays as `src/ui/app/testbenchRef.testutil.ts`, cross-checked against the engine in `timeline.test.ts`.
- Verified: 550 tests, build, lint. Production (Pages base path): gcd 6/6; a wrong check fails with
  "expected 4'b0101, got 4'b0100 at cycle 6"; clicking it shows cycle 6 (result 4); Step continued from cycle 6
  and dropped 12 samples; Back to live returns to cycle 13. Dev: edited vending_machine (real slang synth)
  11/11, time travel works, no console errors.

## Phase 10 — timing (how fast can it run?)

Teaches the main limit in FPGA design: the clock can only tick as fast as the slowest path through the
logic. Two views of the same idea:

- **FPGA (real):** nextpnr already runs static timing analysis. `--report report.json` (now in
  `buildNextpnrArgs`, adds < 0.1 s) gives fmax per clock and the worst path of each kind, step by step:
  cell, port, tile, delay (ns), net and **source lines**. Verified (YoWASP nextpnr 0.11, seed 1): gcd
  154.0 MHz (13 steps, 6.49 ns; 1000 / 6.49 = 154), traffic_light_fsm 323.6 MHz, counter4 447.8 MHz;
  combinational designs report only an `<async>` → `<async>` path (input → output delay, e.g.
  ripple_adder4 6.12 ns, sv_alu 7.97 ns) and no fmax. Every cell name in the report is a `PlacedCell.name`.
  nextpnr prints fmax twice in its log (before and after routing); the JSON has the final one.
- **Gates (textbook):** logic depth = the longest chain of gates between registers/ports, counted in
  gates (unit delay). Exact on the gate view and works even when the design does not fit the chip.

The two need not agree: one LUT holds several gates, and wires cost as much as logic on an FPGA. Saying
so is part of the lesson.

### Contracts (in `src/shared/`)

- `types.ts`: `PathKind`, `TimingPin`, `TimingStep`, `TimingPath`, `ClockTiming`, `TimingReport`,
  `PlacedDesign.timing?`; `GatePath`, `GateDepthReport`, `AnalyzeGateDepthFn`.
- `ice40.ts`: `ICE40_REPORT_FILE`, `--report` in `buildNextpnrArgs`.
- `placed.ts`: `parsePlacedDesign(raw, top, portOrder?, report?)` sets `timing`.
- `timing.ts` (lead): `parseTimingReport`, `clockPort`, `criticalPath` (slowest reg-to-reg, else slowest),
  `pathBreakdown` (logic vs routing ns), `chipPathHighlight` (cells + net names to light up).
- Fixtures: `tests/fixtures/ice40/<name>.timing.json` (raw report); `Example.placed.timing` is filled.
- Engine wiring (lead stopgap in `pnrCore.ts`): `placeAndRoute` results carry `design.timing`.

### Gate depth rules (`AnalyzeGateDepthFn`, Engineer A, `src/engine/timing/`)

- Graph: gate cells of `netlist.modules[top]`. Starts: input port bits and DFF `Q` outputs; ends: output
  port bits and DFF `D` (and set/reset) inputs. Each gate on the way counts 1. Constants are not starts.
- Kinds: in-to-out, in-to-reg, reg-to-reg, reg-to-out (register = any `$_DFF_*` cell). Report the
  deepest path of each kind that has ≥ 1 gate, deepest first. Ties: break deterministically (e.g. by
  the end's port/bit or cell name order) so results are stable across runs.
- Linear time (topological longest path), no recursion that can overflow on 3504-gate designs.

### UI (Engineer B)

- A **Timing** strip/panel: FPGA: "Est. Fmax 154 MHz (critical path: register → register 6.49 ns,
  3.4 logic + 3.1 routing)"; without Fmax the headline names the shown path's kind and delay: "Input → output
  6.12 ns" (combinational, no clock) or "Register → output 1.13 ns · No register-to-register Fmax reported"
  (registers but no reg-to-reg path; never "no clock"). The iCEstick runs at 12 MHz, so show the ratio
  ("12.8× the 12 MHz reference clock frequency"; not "faster"). Gates: "Deepest logic: N gates (from → to)".
- **Show critical path** toggle: FPGA view lights up the path's cells and routed wires
  (`chipPathHighlight`), numbered in order; gate view lights up `GatePath.cells`/`bits` (a collapsed
  submodule box containing path cells lights up as a whole); the editor marks `lines`.
- FPGA step list: each step with type, delay bar (logic vs routing colors), net; clicking a step selects
  its cell/tile. A picker for the other path kinds.
- P&R failed (doesn't fit): the FPGA part says why; gate depth still shows.

### Integration notes (Phase 10)

- Engine: `src/engine/timing/gateDepth.ts` (topological longest path, linear, no recursion). Tests cover
  every example (connectivity, ends, brute-force depth) and the stress designs; `pnrTiming.test.ts` runs real
  nextpnr on edited examples, a clock named `clock`, two clocks, and mult24 (does not fit → clean failure).
- Known limit (A's report): with two clocks, nextpnr's cross-domain path (clk_a → clk_b) is labelled
  `reg-to-reg` with clock clk_a, so `criticalPath` may pick it. Per-clock fmax is still right. All our
  examples have one clock.
- UI: `TimingPanel` (collapsible, under the diagram), `timingView.ts` (view logic + tests), chip-view path
  (orange, numbered steps; clicking a step zooms to that cell), gate-view path reuses the Phase 6 "lit"
  styling (a collapsed submodule box lights up whole), editor marks the path's lines.
- Lead: `engine.ts` imports `analyzeGateDepth` from the engine; B's `gateDepthMock.ts` deleted. CSS fix in
  `TimingPanel.css`: columns and the path picker wrap when the panel is narrow (at 800 px the step list
  overflowed onto the gate column).
- Verified: 633 tests, build, lint, prettier. Production (Pages base path): gcd 154 MHz, 6.49 ns
  (2.3 logic + 4.2 routing), 12.8× headroom, deepest logic 15 gates; chip path drawn; step click → Cell
  zoom; ripple_adder4 "Input → output delay 6.12 ns"; sv_alu 7.97 ns / 14 gates, collapsed box lit;
  mult24 "Doesn't fit" + 40 gates. Dev: edited gcd through real Yosys + nextpnr → 154 MHz. No console errors.
  Main JS 155 → 172 KB gzip (the nine timing reports + panel).
- Fixed after Phase 10 (lead, `analysisCore.ts`): sv_alu showed "1 warning · [FSM-D] syntax error, unexpected
  OP_CAST". In 'auto' the analysis tries read_verilog first only to keep enum names, so its failure on
  SystemVerilog is expected: no warning now (the log still says "verilog failed; retried with slang").
  Gates/iCE40 keep fallback warnings (there slang itself failed).

## Post-Phase 10: more examples, simulation-model disclosure

- New examples (12 total, 96 testbench checks): `enable_counter` (clock enable inside
  `always_ff @(posedge clk) if (en)`; the source explains why `posedge (clk & en)` is bad on FPGAs and isn't
  driven by Step), `mult_comb` (8×8 multiply between an input and an output register; latency 2) and
  `mult_pipe` (four 4×4 partial products registered, then added; latency 3). Both fit the HX1K
  (160 / 169 LCs in the fixture run); estimated Fmax about 102 vs. 138 MHz on the fixture placement.
  Their testbenches stream new inputs every cycle and check each product after its latency.
- Tests with per-example expectations updated: example count, total checks (96), `SEQUENTIAL` in
  `timing.test.ts`, and the gate→source link ratio lowered from 0.6 to 0.55 (enable_counter: 8 of 18 gates
  are enable/reset muxes from Yosys's FF lowering, with no `src`).
- UI: `src/ui/app/AboutSimulator.tsx` (native `popover`, toolbar "About" button) states the simulation model:
  flip-flops start at 0, Z folded into x, FSM recoding suppressed in the analysis, Fmax = nextpnr's estimate
  for one HX1K placement with automatic pins. Same list in README § Limitations / simulation model.
