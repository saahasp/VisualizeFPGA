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

describe('ice40 contracts', async () => {
  const { tileKind, lutBit, ICE40_GRID, buildIce40YosysScript, buildNextpnrArgs } = await import('./ice40.ts')
  it('classifies HX1K tiles', () => {
    expect(tileKind(0, 0)).toBe('empty')
    expect(tileKind(0, 5)).toBe('io')
    expect(tileKind(6, 17)).toBe('io')
    expect(tileKind(3, 5)).toBe('ram')
    expect(tileKind(1, 14)).toBe('logic')
    expect(() => tileKind(ICE40_GRID.width, 0)).toThrow()
  })
  it('evaluates LUT_INIT MSB-first', () => {
    expect(lutBit('0000000000000010', 1, 0, 0, 0)).toBe(1) // index 1
    expect(lutBit('1000000000000000', 1, 1, 1, 1)).toBe(1) // index 15
    expect(lutBit('1000000000000000', 0, 1, 1, 1)).toBe(0)
  })
  it('builds the physical-flow commands', () => {
    expect(buildIce40YosysScript('counter4')).toBe(
      'read_verilog -sv design.sv; synth_ice40 -top counter4 -json synth_ice40.json',
    )
    expect(buildNextpnrArgs().join(' ')).not.toMatch(/svg/)
  })
})

describe('placed fixtures', () => {
  it('parse into PlacedDesigns with placement and routing', async () => {
    const { parseRouting } = await import('./placed.ts')
    for (const ex of EXAMPLES) {
      const d = ex.placed
      expect(d.top).toBe(ex.name)
      expect(d.utilization.logicCells).toBeGreaterThan(0)
      for (const c of d.cells) expect(c.bel.x).toBeLessThan(14)
      expect(
        d.nets.some((n) => n.routing.length > 0),
        ex.name,
      ).toBe(true)
    }
    expect(parseRouting('X0/Y1/glb_netwk_4;;1;X1/Y7/lutff_global:clk;X1/Y7/a.->.b;1')).toEqual([
      { x: 0, y: 1, wire: 'glb_netwk_4', pip: '' },
      { x: 1, y: 7, wire: 'lutff_global:clk', pip: 'a.->.b' },
    ])
    expect(parseRouting(' ')).toEqual([])
  })
})
