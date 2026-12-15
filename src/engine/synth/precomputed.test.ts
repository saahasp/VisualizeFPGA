// Phase 7: the bundled example results must be exactly what the engine returns with default options
// (everything except `log` and `precomputed`), so the UI can show them before Yosys has loaded.
import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import { SCOPEINFO_CELL, stripMetadataCells } from '../../shared/hierarchy.ts'
import { precomputedResults } from '../../shared/precomputed.ts'
import { analysisCore } from '../analysis/analysisCore.ts'
import { pnrCore } from '../pnr/pnrCore.ts'
import { synthCore } from './synthCore.ts'

const strip = <T extends { log: string; precomputed?: boolean }>(r: T) => {
  const { log, precomputed, ...rest } = r
  void log
  void precomputed
  // Round-trip through JSON: the UI receives results via structured clone / JSON fixtures, so only
  // serializable content matters (e.g. no `undefined`-valued keys).
  return JSON.parse(JSON.stringify(rest)) as unknown
}

describe('precomputedResults(ex) == engine results with default options', () => {
  for (const ex of EXAMPLES) {
    describe(ex.name, () => {
      const pre = precomputedResults(ex)

      it('synth: netlist, top, hierarchy, frontend, warnings', async () => {
        const r = await synthCore(ex.source)
        if (!r.ok) throw new Error(JSON.stringify(r.errors))
        expect(r.precomputed).toBeUndefined()
        expect(strip(r)).toEqual(strip(pre.synth))
      })

      it('pnr: placed design, frontend, warnings', async () => {
        const r = await pnrCore(ex.source)
        if (!r.ok) throw new Error(JSON.stringify(r.errors))
        expect(strip(r)).toEqual(strip(pre.pnr))
      })

      it('analysis: netlist, FSMs, frontend, warnings', async () => {
        const r = await analysisCore(ex.source)
        if (!r.ok) throw new Error(JSON.stringify(r.errors))
        // Known fixture difference (reported to the lead): scripts/gen-fixtures.ts keeps the metadata-only
        // $scopeinfo cells in analysis netlists (ripple_adder4 via read_verilog keeps its hierarchy until
        // `flatten`); analysisCore drops them. Nothing else may differ.
        const fixtureCells = Object.values(pre.analysis.analysis.netlist.modules[ex.name].cells)
        if (ex.name !== 'ripple_adder4') expect(fixtureCells.map((c) => c.type)).not.toContain(SCOPEINFO_CELL)
        stripMetadataCells(pre.analysis.analysis.netlist)
        expect(strip(r)).toEqual(strip(pre.analysis))
      })
    })
  }
})
