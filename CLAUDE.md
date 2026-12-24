# CLAUDE.md — FPGA Visualizer

Read `SPEC.md` and `src/shared/types.ts` before writing code.

## Commands

- `npm run dev` — dev server (http://localhost:5173)
- `npm test` — Vitest, run once (`npm run test:watch` to watch)
- `npm run build` — typecheck (`tsc -b`) + production build
- `npm run lint` — oxlint · `npm run format` — prettier
- `npm run fixtures` — regenerate `tests/fixtures/**` from `examples/*.sv` (lead only). Then run
  `UPDATE_LAYOUTS=1 npx vitest run src/ui/render/exampleLayouts.test.ts` to rewrite the precomputed example
  layouts (`src/ui/render/precomputed/`, generated, Prettier-ignored); the normal test run fails if they are stale.
- `npm run chipdb` — build `public/nextpnr/ice40-1k.tar` (runs automatically before dev/build/test)
- `npm run e2e` — Playwright browser smoke tests (`e2e/`, chromium): builds with `BASE_PATH=/VisualizeFPGA/` and
  tests it via `vite preview`, like GitHub Pages. `npm run e2e:dev` runs them against the dev server. First
  time: `npx playwright install chromium`. CI (`.github/workflows/ci.yml`) runs lint, prettier, tests, build, e2e.

## Folder ownership

| Path                                                                         | Owner                                                 |
| ---------------------------------------------------------------------------- | ----------------------------------------------------- |
| `src/engine/{synth,sim,pnr,analysis,trace,testbench,timing}/`                | Engineer A (branch `engine`, folder `../fpga-engine`) |
| `src/ui/{render,app,chip,fsmd,wave}/`                                        | Engineer B (branch `ui`, folder `../fpga-ui`)         |
| `src/shared/`, `examples/`, `tests/fixtures/`, `scripts/`, root config, docs | Lead (branch `main`)                                  |

- Edit only your own folders. Need a contract change in `src/shared/`? Stop and report the exact proposed
  diff to the lead; don't edit it. Need a new npm dependency? Allowed, but mention it in your report.
- Engine code must not import from `src/ui/`; UI code must not import engine internals — only
  `src/engine/*/index.ts` (and only after integration; until then use fixtures + a mock).
- Tests live next to code as `*.test.ts(x)`.

## Conventions

- TypeScript strict, ES modules, import with explicit `.ts`/`.tsx` extensions (as in `src/shared`).
- Prettier: no semicolons, single quotes, width 110. Run `npm run format` before committing.
- Small focused commits with clear messages. Commit often on your branch. Don't push, don't merge.

## Definition of done

1. `npm test`, `npm run build`, and `npm run lint` all pass with no errors.
   Browser features must also be checked in **both** `npm run dev` and a production build (`npm run build` +
   `npx vite preview`): dev-only bundling problems (e.g. Vite pre-bundling a WASM package) don't show up in tests.
2. Works on all five example designs in `examples/` (tests prove it, not claims).
3. Contracts in `src/shared/` unchanged (or a change was approved by the lead).
4. Report: what was done, what was verified (commands + results), what's blocked. Keep it short.
