# Handoff for the next lead (Boss agent)

State on 2026-12-15: Phases 0–10 done, merged, live at https://saahasp.github.io/VisualizeFPGA/ (deploys on
every push to `main`). Nothing in progress. `main`, `engine` and `ui` are all at the same commit.

Read in this order: this file → `CLAUDE.md` (rules for everyone) → `SPEC.md` (design + per-phase findings,
contracts, integration notes) → `ROADMAP.md` → `src/shared/types.ts`. The original brief is the user's
`BOSS_PROMPT.md` (was in `~/Downloads`; not in the repo); the rules from it are summarized below.

## The setup

- **You are the lead/PM.** You own `src/shared/` (contracts), `examples/`, `tests/fixtures/`, `scripts/`,
  root config and docs. You write the engineer prompts, then integrate and verify.
- **Two engineers**, each a separate chat the user opens, connects to a folder and pastes your prompt into:
  - Engineer A — engine (`src/engine/**`), folder `/Users/saahasparasa/Projects/fpga-engine`, branch `engine`.
  - Engineer B — UI (`src/ui/**`), folder `/Users/saahasparasa/Projects/fpga-ui`, branch `ui`.
  - They are git worktrees of this repo. B is usually slower (browser checks). Splitting B into two agents was
    considered and rejected: they would collide in `App.tsx`/`engine.ts`. Instead, move non-visual logic
    to A or to `src/shared/` (you).
- **The user is not technical about git.** They say "Set up Phase N", then "integrate Phase N", then
  "it works, what next". Keep reports short and plain: what changed, what was verified, what's left.

## Phase loop

1. **Set up:** check the real tools first (run Yosys/nextpnr in Node, e.g. a scratch `.mjs` importing
   `@yowasp/yosys`), and record the findings in SPEC.md. Write the contracts in `src/shared/` and give B real
   fixtures, so B never waits for A (Phase 10 did this by writing the parser in `src/shared/timing.ts`). Add
   SPEC/ROADMAP sections, commit, push, run `git merge --ff-only main` in both worktrees, then give the user
   two prompts.
   Each prompt states: folder, branch, what to read, the tasks, the exact browser checks (B), "commit, don't
   push or merge", and a short report.
2. **Integrate:**
   - **Confirm both engineers are finished first.** Check `git log main..HEAD` times, `git status` and files
     newer than the last commit in each worktree. If a commit is under ~2 minutes old, watch for 2 minutes.
     (The user once said "integrate" too early.)
   - Merge with `git merge --no-ff engine` and then `ui`. Replace B's mock seam in `src/ui/app/engine.ts`
     with direct engine imports, and delete the mock.
   - Run `npm test`, `npm run build`, `npm run lint` and `npx prettier --check .`.
   - Check in the browser, **both** production and dev (below). Fix small issues yourself; it's fine to
     mark lead stopgaps in an engineer's folder with a comment. Then tell that engineer.
   - Add "Integration notes (Phase N)" to SPEC, commit with the `Co-Authored-By: Claude
<noreply@anthropic.com>` line, push, wait for the deploy (`gh run list --branch main --limit 1`), and
     fast-forward both worktrees.
3. Never commit `.claude/`; always use `git add -A ':!.claude'`. Stop your preview servers when done:
   Vite allows one dev server per project, and a leftover one blocks the user's `npm run dev`.

## Browser verification (Claude Browser preview tools)

- **Automated first:** `npm run e2e` (production build under `/VisualizeFPGA/` via `vite preview`) and
  `npm run e2e:dev` (dev server) run the Playwright smoke tests in `e2e/`: counter loads with no console
  errors, Run tests passes, Step changes `count`, the FPGA view shows placement, and a share-link edited
  design runs real Yosys (slang badge, not precomputed). CI (`.github/workflows/ci.yml`) runs them on every
  push and PR. They replace neither the manual checks below nor the 1440/1024/800 width checks.
- `.claude/launch.json` (local, not committed) has: `fpga-dev` (5175), `fpga-preview` (5176),
  `fpga-ui-dev` (5174), `fpga-ui-preview` (5177), and `fpga-pages-preview`
  (`vite preview --base /VisualizeFPGA/`, 5178). For the last one, build with
  `BASE_PATH=/VisualizeFPGA/ npm run build` first and navigate to `/VisualizeFPGA/`.
- Unedited examples are **precomputed** (no WASM). To force a real Yosys/nextpnr run, load an edited
  source through a share link: `#v1/` + base64url(deflate-raw(JSON `{src, tb?}`)). In Python:
  `zlib.compressobj(9, zlib.DEFLATED, -15)` + `urlsafe_b64encode`, strip `=`. The "slang" badge (instead of
  "precomputed example") proves a real run happened.
- `element.click()` from `preview_eval` does not trigger many React buttons. Tag the element
  (`setAttribute('data-x', …)`) and use `preview_click`. Monaco renders nbsp, so normalize text before
  matching.
- The pane is headless: requestAnimationFrame runs at about 1 fps, so frame timings mean nothing. Measure
  main-thread cost instead. Real smoothness has never been checked on a real machine.
- Check widths 1440, 1024 and 800 when a change adds UI; Phase 10's panel overflowed at 800 px.

## Gotchas that cost time before

- **Vite and YoWASP:** never let Vite pre-bundle the YoWASP packages (`optimizeDeps.exclude`). Dev-only
  breakage is why every browser check happens in both dev and production.
- **Parsers:** `read_slang` needs `--threads 1` in WASM. Gate and iCE40 flows try slang then verilog; the
  analysis flow tries verilog first (it keeps enum state names). In auto mode the analysis's verilog failure
  is not a warning.
- **After `npm run fixtures`:** run `UPDATE_LAYOUTS=1 npx vitest run src/ui/render/exampleLayouts.test.ts`,
  or the normal tests fail on stale layouts.
- **nextpnr:** never pass `--routed-svg` (it takes about 150 s). `--report` is cheap and is used for timing.
- **The chip:** a slim HX1K chipdb tar (`npm run chipdb`, runs automatically). mult24 (tests/stress) does
  not fit on it, and that's expected.

## Open items and ideas (details in ROADMAP.md)

- **Recommended next:** have real people try the site, then decide. If the goal is teaching, Phase 11 =
  guided lessons (testbenches as automatic grading).
- **Small polish:** a resizable Timing panel (the diagram gets short at 1024 px); with two clocks,
  `criticalPath` may pick a cross-domain path; ~1.2 MB of unused nextpnr WASM (needs a vendor patch).
- **Other FPGAs:** iCE40 UP5K is realistic (same package, 68 MB chipdb). ECP5, Gowin and MachXO2 would mean
  rebuilding the whole chip layer. Xilinx and Intel are impossible (no open place and route).
- **Other ideas:** bitstream download for iCEstick owners; PCF pin constraints; a README screenshot.
- **Tell Engineer A next time:** the lead changed `src/engine/analysis/analysisCore.ts` (no fallback
  warning in auto) and `src/engine/pnr/pnrCore.ts` (passes the timing report).
