import { describe, expect, it } from 'vitest'
import { EXAMPLES } from './examples.ts'
import { buildYosysScript, isAllowedCell } from './yosys.ts'

describe('shared contracts', () => {
  it('every fixture has its top module and only allowed cells', () => {
    expect(EXAMPLES).toHaveLength(12)
    for (const ex of EXAMPLES) {
      const mod = ex.fixture.modules[ex.name]
      expect(mod, ex.name).toBeDefined()
      expect(ex.source).toContain(`module ${ex.name}`)
      for (const cell of Object.values(mod.cells)) expect(isAllowedCell(cell.type), cell.type).toBe(true)
    }
  })

  it('builds the canonical script', () => {
    expect(buildYosysScript('counter4')).toContain('synth -nofsm -noabc -top counter4')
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
      'read_slang --threads 1 design.sv; setattr -set fsm_encoding "none" w:*; synth_ice40 -top counter4 -json synth_ice40.json',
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

describe('fsm analysis', async () => {
  const { currentStateIndex } = await import('./fsm.ts')
  const byName = (n: string) => EXAMPLES.find((e) => e.name === n)!
  const names = (n: string) => byName(n).analysis.fsms[0].states.map((s) => s.name)

  it('finds exactly the expected FSMs with enum names', () => {
    for (const ex of EXAMPLES) {
      const want = ['traffic_light_fsm', 'vending_machine', 'gcd'].includes(ex.name) ? 1 : 0
      expect(ex.analysis.fsms, ex.name).toHaveLength(want)
    }
    expect(names('traffic_light_fsm').sort()).toEqual(['GREEN', 'RED', 'YELLOW'])
    expect(names('gcd').sort()).toEqual(['CALC', 'DONE', 'IDLE'])
    expect(names('vending_machine').sort()).toEqual(['S0', 'S10', 'S15', 'S20', 'S5'])
  })

  it('decodes the traffic light transitions (matches yosys fsm_info)', () => {
    const f = byName('traffic_light_fsm').analysis.fsms[0]
    const name = (i: number) => f.states[i].name
    expect(f.inputs.map((s) => s.label)).toEqual(['rst'])
    expect(name(f.resetState!)).toBe('GREEN')
    const arcs = f.transitions.map((t) => `${name(t.from)}-${t.when.join('')}->${name(t.to)}`).sort()
    expect(arcs).toEqual([
      'GREEN-0->YELLOW',
      'GREEN-1->GREEN',
      'RED--->GREEN',
      'YELLOW-0->RED',
      'YELLOW-1->GREEN',
    ])
  })

  it('reads the live state from gate-level values', () => {
    const ex = byName('gcd')
    const f = ex.analysis.fsms[0]
    const bits = ex.fixture.modules.gcd.netnames.state.bits as number[]
    const calc = f.states.findIndex((s) => s.name === 'CALC') // code 01
    const values = new Map<number, 0 | 1 | 'x'>([
      [bits[0], 1],
      [bits[1], 0],
    ])
    expect(currentStateIndex(f, ex.fixture, 'gcd', values)).toBe(calc)
    expect(currentStateIndex(f, ex.fixture, 'gcd', new Map([[bits[0], 'x']]))).toBeNull()
  })
})

describe('frontends (Phase 5)', async () => {
  const { readCommand, sortPortsBySource, buildYosysScript, DEFAULT_FRONTEND } = await import('./yosys.ts')
  const { buildAnalysisScript } = await import('./fsm.ts')
  const { buildIce40YosysScript } = await import('./ice40.ts')

  it('uses slang single-threaded by default, read_verilog for the FSM analysis', () => {
    expect(DEFAULT_FRONTEND).toBe('slang')
    expect(readCommand('slang')).toBe('read_slang --threads 1 design.sv')
    expect(buildYosysScript('x')).toMatch(/^read_slang --threads 1 --best-effort-hierarchy design\.sv; /)
    expect(buildIce40YosysScript('x')).toMatch(/^read_slang --threads 1 design\.sv; /)
    expect(buildAnalysisScript('x')).toMatch(/^read_verilog -sv design\.sv; /)
    expect(buildYosysScript('x', 'verilog')).toMatch(/^read_verilog -sv design\.sv; /)
  })

  it('sorts ports into source order', () => {
    const mod = {
      ports: { y: 1, z: 2, req: 3 },
      netnames: {
        y: { attributes: { src: 'd.sv:10.71' } },
        z: { attributes: { src: 'd.sv:10.93' } },
        req: { attributes: { src: 'd.sv:10.47' } },
      },
    }
    sortPortsBySource(mod)
    expect(Object.keys(mod.ports)).toEqual(['req', 'y', 'z'])
  })

  it('every fixture lists ports in declaration order', () => {
    for (const ex of EXAMPLES) {
      const header = ex.source.slice(ex.source.indexOf(`module ${ex.name}`))
      const declared = Object.keys(ex.fixture.modules[ex.name].ports).map((p) =>
        header.search(new RegExp(`\\b${p}\\b`)),
      )
      expect(declared, ex.name).toEqual([...declared].sort((a, b) => a - b))
    }
  })
})

describe('testbenches (Phase 9)', () => {
  it('every example ships a testbench with checks', () => {
    for (const ex of EXAMPLES) {
      expect(ex.testbench.length, ex.name).toBeGreaterThan(0)
      expect(ex.testbench, ex.name).toMatch(/(^|;)\s*(check|expect)\s/m)
    }
  })
})
