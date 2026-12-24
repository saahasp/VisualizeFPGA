import { describe, expect, it } from 'vitest'
import { EXAMPLES } from './examples.ts'
import {
  baseModuleName,
  buildHierarchy,
  flattenHierarchy,
  parseSrc,
  SCOPEINFO_CELL,
  srcLines,
  stripMetadataCells,
} from './hierarchy.ts'
import type { YosysNetlist } from './types.ts'
import { buildYosysScript } from './yosys.ts'

const ex = (name: string) => EXAMPLES.find((e) => e.name === name)!

describe('hierarchy contracts (Phase 6)', () => {
  it('builds the gate script: keep hierarchy, direct mapping, flatten -scopename last', () => {
    const s = buildYosysScript('ripple_adder4')
    expect(s.startsWith('read_slang --threads 1 --best-effort-hierarchy design.sv; ')).toBe(true)
    expect(s).toContain('synth -nofsm -noabc -top ripple_adder4')
    expect(s).not.toContain('abc -g')
    expect(s).toMatch(/flatten -scopename; opt_clean; write_json out\.json$/)
    expect(buildYosysScript('x', 'slang', 'abc')).toContain(
      'dfflegalize -cell $_DFF_P_ 01 -cell $_DFF_PP0_ 01 -cell $_DFF_PP1_ 01; abc -g AND,OR,XOR,MUX',
    )
    expect(buildYosysScript('x', 'verilog').startsWith('read_verilog -sv design.sv; ')).toBe(true)
  })

  it('parses src attributes', () => {
    expect(parseSrc('design.sv:9.19-9.30')).toEqual([{ line: 9, col: 19, endLine: 9, endCol: 30 }])
    expect(parseSrc('design.sv:24.12')).toEqual([{ line: 24, col: 12 }])
    expect(parseSrc('d.sv:2.1-11.10|d.sv:5.3-5.9')).toHaveLength(2)
    expect(parseSrc(undefined)).toEqual([])
    expect(parseSrc('garbage')).toEqual([])
    expect(srcLines('d.sv:3.1-5.2|d.sv:4.1-4.9|d.sv:9.1-9.2')).toEqual([3, 4, 5, 9])
  })

  it('strips uniquifying suffixes from module names', () => {
    expect(baseModuleName('fa$ripple_adder4.bit_slice[0].u_fa')).toBe('fa')
    expect(baseModuleName('$paramod\\fa\\W=4')).toBe('fa')
    expect(baseModuleName('alu_core')).toBe('alu_core')
  })

  it('ripple_adder4: four fa instances from one generate loop', () => {
    const h = ex('ripple_adder4').hierarchy
    expect(h).toMatchObject({ path: '', label: 'ripple_adder4', module: 'ripple_adder4', cells: [] })
    expect(h.children.map((c) => c.label)).toEqual([0, 1, 2, 3].map((i) => `bit_slice[${i}].u_fa`))
    for (const c of h.children) {
      expect(c).toMatchObject({
        module: 'fa',
        instanceSrc: { line: 24 },
        moduleSrc: { line: 2 },
        children: [],
      })
      expect(c.cells).toHaveLength(5) // 2 XOR, 2 AND, 1 OR
    }
  })

  it('sv_alu: interface-connected alu_core instance', () => {
    const h = ex('sv_alu').hierarchy
    expect(h.children).toHaveLength(1)
    expect(h.children[0]).toMatchObject({ path: 'core', module: 'alu_core', instanceSrc: { line: 50 } })
  })

  it('every fixture: hierarchy covers each cell exactly once, no $scopeinfo left, gates link to source', () => {
    for (const e of EXAMPLES) {
      const cells = Object.keys(e.fixture.modules[e.name].cells)
      const listed = flattenHierarchy(e.hierarchy).flatMap((n) => n.cells)
      expect(listed.sort(), e.name).toEqual([...cells].sort())
      const mod = e.fixture.modules[e.name]
      expect(Object.values(mod.cells).some((c) => (c.type as string) === SCOPEINFO_CELL)).toBe(false)
      const linked = Object.values(mod.cells).filter((c) => srcLines(c.attributes.src).length > 0).length
      // 0.55: enable_counter's 8 enable/reset muxes (of 18 gates) come from Yosys's FF lowering without src.
      expect(linked / cells.length, e.name).toBeGreaterThanOrEqual(0.55)
    }
  })

  it('works on netlists without hierarchy and nested scopes', () => {
    const cell = (type: string, attributes: Record<string, string> = {}) => ({
      hide_name: 1 as const,
      type,
      parameters: {},
      attributes,
      port_directions: {},
      connections: {},
    })
    const n = {
      modules: {
        t: {
          attributes: { src: 'd.sv:1.1-9.9' },
          ports: {},
          netnames: {},
          cells: {
            g0: cell('$_AND_'),
            a: cell(SCOPEINFO_CELL, { module: 'm1', cell_src: 'd.sv:5.3' }),
            'a.gen[0].b': cell(SCOPEINFO_CELL, { module: 'm2$x', cell_src: 'd.sv:12.3' }),
            g1: cell('$_OR_', { scopename: 'a' }),
            g2: cell('$_XOR_', { scopename: 'a.gen[0].b' }),
            g3: cell('$_NOT_', { scopename: 'a.gen[0]' }), // generate scope -> nearest instance
          },
        },
      },
    } as unknown as YosysNetlist<string>
    const h = buildHierarchy(n, 't')
    expect(h.cells).toEqual(['g0'])
    expect(h.children[0]).toMatchObject({ path: 'a', module: 'm1', cells: ['g1', 'g3'] })
    expect(h.children[0].children[0]).toMatchObject({ label: 'gen[0].b', module: 'm2', cells: ['g2'] })
    stripMetadataCells(n)
    expect(Object.keys(n.modules.t.cells)).toEqual(['g0', 'g1', 'g2', 'g3'])
  })
})
