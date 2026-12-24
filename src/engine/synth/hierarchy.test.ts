// Phase 6: module hierarchy, source-line data and the direct -> abc mapping fallback.
import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import { flattenHierarchy, type HierarchyNode } from '../../shared/hierarchy.ts'
import type { Logic, SynthError, YosysNetlist } from '../../shared/types.ts'
import type { GateMapping } from '../../shared/yosys.ts'
import { createSimulator } from '../sim/index.ts'
import { synthCore, withMappingFallback } from './synthCore.ts'

const example = (name: string) => EXAMPLES.find((e) => e.name === name)!
const toInt = (bits: Logic[]) => bits.reduce<number>((a, b, i) => a | ((b === 1 ? 1 : 0) << i), 0)
/** Tree without cell names: shape, labels, modules (cell names differ between frontends). */
const shape = (n: HierarchyNode): unknown => ({
  label: n.label,
  module: n.module,
  children: n.children.map(shape),
})

async function synthOk(source: string, top?: string, frontend?: 'slang' | 'verilog') {
  const r = await synthCore(source, top, frontend ? { frontend } : {})
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  return r
}

describe('hierarchy on every example', () => {
  for (const ex of EXAMPLES) {
    it(`${ex.name}: equals its fixture; every cell in exactly one node; mostly with src`, async () => {
      const r = await synthOk(ex.source, ex.name)
      expect(r.hierarchy).toEqual(ex.hierarchy)
      const cells = Object.entries(r.netlist.modules[r.top].cells)
      expect(cells.map(([, c]) => c.type)).not.toContain('$scopeinfo')
      const inTree = flattenHierarchy(r.hierarchy!).flatMap((n) => n.cells)
      expect(inTree.length).toBe(new Set(inTree).size) // no cell twice
      expect(new Set(inTree)).toEqual(new Set(cells.map(([name]) => name))) // every cell, nothing else
      const withSrc = cells.filter(([, c]) => c.attributes?.src).length
      // 0.55: enable_counter's 8 enable/reset muxes (of 18 gates) come from Yosys's FF lowering without src.
      expect(withSrc / cells.length, `${withSrc}/${cells.length} gates with src`).toBeGreaterThanOrEqual(0.55)
      expect(r.log).not.toContain('retried with abc')
    })
  }
})

describe('ripple_adder4', () => {
  const ex = example('ripple_adder4')

  it('has 4 fa instances created on line 24, one per generate iteration', async () => {
    const h = (await synthOk(ex.source)).hierarchy!
    expect(h.module).toBe('ripple_adder4')
    expect(h.children.map((c) => c.label)).toEqual([0, 1, 2, 3].map((i) => `bit_slice[${i}].u_fa`))
    for (const c of h.children) {
      expect(c.module).toBe('fa')
      expect(c.instanceSrc?.line).toBe(24)
      expect(c.moduleSrc?.line).toBe(2)
      expect(c.cells.length).toBeGreaterThan(0)
      expect(c.children).toEqual([])
    }
  })

  it('adds correctly for all 512 inputs', async () => {
    const r = await synthOk(ex.source)
    const sim = createSimulator(r.netlist, r.top)
    for (let a = 0; a < 16; a++)
      for (let b = 0; b < 16; b++)
        for (let cin = 0; cin < 2; cin++) {
          sim.setInput('a', a)
          sim.setInput('b', b)
          sim.setInput('cin', cin)
          const out = sim.getOutputs()
          expect(toInt(out.sum) | (toInt(out.cout) << 4), `${a}+${b}+${cin}`).toBe(a + b + cin)
        }
  })

  it('read_verilog gives the same tree shape (and still covers every cell)', async () => {
    const slang = (await synthOk(ex.source, undefined, 'slang')).hierarchy!
    const rv = await synthOk(ex.source, undefined, 'verilog')
    expect(rv.frontend).toBe('verilog')
    expect(shape(rv.hierarchy!)).toEqual(shape(slang))
    expect(rv.hierarchy!.children.map((c) => c.instanceSrc?.line)).toEqual([24, 24, 24, 24])
    const inTree = flattenHierarchy(rv.hierarchy!).flatMap((n) => n.cells)
    expect(inTree.sort()).toEqual(Object.keys(rv.netlist.modules[rv.top].cells).sort())
  })
})

describe('other hierarchies', () => {
  it('sv_alu has the core instance of alu_core (line 50)', async () => {
    const h = (await synthOk(example('sv_alu').source)).hierarchy!
    expect(h.children).toHaveLength(1)
    expect(h.children[0]).toMatchObject({ path: 'core', label: 'core', module: 'alu_core' })
    expect(h.children[0].instanceSrc?.line).toBe(50)
  })

  it('flat designs get just the top node holding every cell', async () => {
    const r = await synthOk(example('counter4').source)
    expect(r.hierarchy).toMatchObject({ path: '', label: 'counter4', module: 'counter4', children: [] })
    expect(r.hierarchy!.cells.length).toBe(Object.keys(r.netlist.modules.counter4.cells).length)
  })

  it('nested instances nest (labels relative to the parent)', async () => {
    const src = [
      'module inv(input logic a, output logic y); assign y = ~a; endmodule',
      'module mid(input logic a, output logic y); logic t; inv i0(.a(a), .y(t)); inv i1(.a(t), .y(y)); endmodule',
      'module topm(input logic a, b, output logic y); logic t; mid m(.a(a), .y(t)); assign y = t & b; endmodule',
    ].join('\n')
    for (const frontend of ['slang', 'verilog'] as const) {
      const h = (await synthOk(src, 'topm', frontend)).hierarchy!
      expect(shape(h), frontend).toEqual({
        label: 'topm',
        module: 'topm',
        children: [
          {
            label: 'm',
            module: 'mid',
            children: [
              { label: 'i0', module: 'inv', children: [] },
              { label: 'i1', module: 'inv', children: [] },
            ],
          },
        ],
      })
      expect(h.children[0].children.map((c) => c.path)).toEqual(['m.i0', 'm.i1'])
    }
  })
})

describe('mapping fallback (direct, then abc)', () => {
  const netlist = {} as YosysNetlist<string>
  const bad = (type: string): SynthError => ({ message: `Unsupported cell type ${type} (cell "c")` })
  const fake = (outcomes: Record<GateMapping, SynthError[]>) => {
    const calls: GateMapping[] = []
    const run = async (mapping: GateMapping) => {
      calls.push(mapping)
      return { netlist, top: 't', log: `${mapping} log`, bad: outcomes[mapping] }
    }
    return { calls, run }
  }

  it('direct ok: no abc run', async () => {
    const f = fake({ direct: [], abc: [] })
    expect(await withMappingFallback(f.run)).toMatchObject({ mapping: 'direct', bad: [], log: 'direct log' })
    expect(f.calls).toEqual(['direct'])
  })

  it('direct leaves a disallowed type, abc fixes it: abc result, note in the log, no warning', async () => {
    const f = fake({ direct: [bad('$_NMUX_')], abc: [] })
    const r = await withMappingFallback(f.run)
    expect(f.calls).toEqual(['direct', 'abc'])
    expect(r).toMatchObject({ mapping: 'abc', bad: [] })
    expect(r.done ? undefined : r.log).toMatch(
      /direct log[\s\S]*direct mapping left \$_NMUX_; retried with abc[\s\S]*abc log/,
    )
  })

  it('both mappings leave disallowed types: the abc errors', async () => {
    const f = fake({ direct: [bad('$_TBUF_')], abc: [bad('$_TBUF_')] })
    expect(await withMappingFallback(f.run)).toMatchObject({ mapping: 'abc', bad: [bad('$_TBUF_')] })
  })

  it('a run that fails outright is final', async () => {
    const done = { result: { ok: false as const, errors: [], log: '' }, retry: true }
    const calls: GateMapping[] = []
    const r = await withMappingFallback(async (m) => (calls.push(m), { done }))
    expect(r.done).toBe(done)
    expect(calls).toEqual(['direct'])
  })

  it('end to end: a tristate goes through the fallback and stays an error', async () => {
    const r = await synthCore(
      "module t(input logic a, en, output tri y); assign y = en ? a : 1'bz; endmodule",
    )
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors[0].message).toMatch(/\$_TBUF_/)
    expect(r.log).toContain('direct mapping left $_TBUF_; retried with abc')
  })
})
