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
- `step()`: every clock input → 1 (settle), → 0 (settle). FFs sample D on rising C, all at once
  (non-blocking semantics). Async R is level-sensitive.
- Combinational loops: settle with an iteration cap; nets still changing get `'x'`.
- A clock is any top-level input that (directly) drives a FF `C` pin. With `dfflegalize`, a negedge
  clock reaches `C` through a `$_NOT_`; treat inputs reaching `C` through `$_NOT_`/`$_BUF_` as clocks too.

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

- Vite must not pre-bundle `@yowasp/yosys` (`optimizeDeps.exclude` in `vite.config.ts`). Pre-bundling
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
