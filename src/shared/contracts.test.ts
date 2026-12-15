import { describe, expect, it } from 'vitest'
import { EXAMPLES } from './examples.ts'
import { buildYosysScript, isAllowedCell } from './yosys.ts'

describe('shared contracts', () => {
  it('every fixture has its top module and only allowed cells', () => {
    expect(EXAMPLES).toHaveLength(5)
    for (const ex of EXAMPLES) {
      const mod = ex.fixture.modules[ex.name]
      expect(mod, ex.name).toBeDefined()
      expect(ex.source).toContain(`module ${ex.name}`)
      for (const cell of Object.values(mod.cells)) expect(isAllowedCell(cell.type), cell.type).toBe(true)
    }
  })

  it('builds the canonical script', () => {
    expect(buildYosysScript('counter4')).toContain('synth -flatten -top counter4')
    expect(buildYosysScript()).toContain('-auto-top')
  })
})
