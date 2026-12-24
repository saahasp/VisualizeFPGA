// Example designs bundled with the app. Owned by the lead.
// Convention: file name == top module name. To add an example: put <name>.sv (and a <name>.tb testbench)
// in examples/, add the name to ORDER, run `npm run fixtures`.
import { parseFsms } from './fsm.ts'
import type { HierarchyNode } from './hierarchy.ts'
import { parsePlacedDesign } from './placed.ts'
import type { DesignAnalysis, ExampleMeta, PlacedDesign, YosysNetlist } from './types.ts'

export interface Example {
  /** Top module name, also the file name in examples/. */
  name: string
  source: string
  /** Pre-synthesized gate-level netlist (tests/fixtures/<name>.json), same script as runtime. */
  fixture: YosysNetlist
  /** Pre-placed iCE40 design (tests/fixtures/ice40/<name>.placed.json), same flow as runtime. */
  placed: PlacedDesign
  /** FSM-D analysis (tests/fixtures/analysis/<name>.json), same flow as runtime. */
  analysis: DesignAnalysis
  /** Module instance tree (tests/fixtures/hierarchy/<name>.json) = SynthResult.hierarchy at runtime. */
  hierarchy: HierarchyNode
  /** Phase 7: frontend + warnings of each flow under default options (tests/fixtures/meta.json). */
  meta: ExampleMeta
  /** Phase 9: default testbench (examples/<name>.tb, language in SPEC.md § Phase 9). All checks pass. */
  testbench: string
}

const META = Object.values(
  import.meta.glob<unknown>('../../tests/fixtures/meta.json', { import: 'default', eager: true }),
)[0] as Record<string, ExampleMeta>

/** Dropdown order: simplest first. */
const ORDER = [
  'and_gate',
  'full_adder',
  'ripple_adder4',
  'mux2',
  'counter4',
  'enable_counter',
  'traffic_light_fsm',
  'vending_machine',
  'gcd',
  'sv_alu',
  'mult_comb',
  'mult_pipe',
] as const

const sources = import.meta.glob<string>('../../examples/*.sv', {
  query: '?raw',
  import: 'default',
  eager: true,
})
const testbenches = import.meta.glob<string>('../../examples/*.tb', {
  query: '?raw',
  import: 'default',
  eager: true,
})
const gates = import.meta.glob<unknown>('../../tests/fixtures/*.json', { import: 'default', eager: true })
const placed = import.meta.glob<unknown>('../../tests/fixtures/ice40/*.placed.json', {
  import: 'default',
  eager: true,
})
const timings = import.meta.glob<unknown>('../../tests/fixtures/ice40/*.timing.json', {
  import: 'default',
  eager: true,
})
const hierarchies = import.meta.glob<unknown>('../../tests/fixtures/hierarchy/*.json', {
  import: 'default',
  eager: true,
})
const analyses = import.meta.glob<unknown>('../../tests/fixtures/analysis/*.json', {
  import: 'default',
  eager: true,
})

function need<T>(map: Record<string, T>, path: string): T {
  if (!(path in map)) throw new Error(`missing ${path} (run npm run fixtures)`)
  return map[path]
}

export const EXAMPLES: readonly Example[] = ORDER.map((name) => {
  const analysisNetlist = need(analyses, `../../tests/fixtures/analysis/${name}.json`) as YosysNetlist<string>
  return {
    name,
    source: need(sources, `../../examples/${name}.sv`),
    fixture: need(gates, `../../tests/fixtures/${name}.json`) as YosysNetlist,
    placed: parsePlacedDesign(
      need(placed, `../../tests/fixtures/ice40/${name}.placed.json`) as YosysNetlist<string>,
      name,
      Object.keys((need(gates, `../../tests/fixtures/${name}.json`) as YosysNetlist).modules[name].ports),
      need(timings, `../../tests/fixtures/ice40/${name}.timing.json`),
    ),
    analysis: { top: name, netlist: analysisNetlist, fsms: parseFsms(analysisNetlist, name) },
    hierarchy: need(hierarchies, `../../tests/fixtures/hierarchy/${name}.json`) as HierarchyNode,
    meta: need(META, name),
    testbench: need(testbenches, `../../examples/${name}.tb`),
  }
})
