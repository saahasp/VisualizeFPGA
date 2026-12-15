import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import type { HierarchyNode, YosysModule } from '../../shared/types.ts'
import { blockNodeId, boxNodeId, cellNodeId, netlistToElk } from './graph.ts'
import { allCells, cellsOnLines, instancePaths, normalizeHierarchy } from './hierarchy.ts'
import { computeLayout, layoutModule } from './layout.ts'

const ex = (name: string) => {
  const e = EXAMPLES.find((x) => x.name === name)!
  const mod = e.fixture.modules[name]
  return { e, mod, hier: normalizeHierarchy(e.hierarchy, mod, name) }
}

/** ripple_adder4 with its 4 full adders nested one level deeper (synthetic: none of the examples nests). */
function nested(): { mod: YosysModule; hier: HierarchyNode } {
  const { mod, hier } = ex('ripple_adder4')
  const outer: HierarchyNode = {
    path: 'outer',
    label: 'outer',
    module: 'wrap',
    cells: [],
    children: hier.children.slice(0, 2),
  }
  return { mod, hier: { ...hier, children: [outer, ...hier.children.slice(2)] } }
}

const inside = (n: { x: number; y: number; width: number; height: number }, b: typeof n) =>
  n.x >= b.x - 0.5 &&
  n.y >= b.y - 0.5 &&
  n.x + n.width <= b.x + b.width + 0.5 &&
  n.y + n.height <= b.y + b.height + 0.5

describe('normalizeHierarchy', () => {
  it.each(EXAMPLES.map((e) => e.name))('%s: every netlist cell exactly once', (name) => {
    const { mod, hier } = ex(name)
    const cells = allCells(hier)
    expect(new Set(cells).size).toBe(cells.length)
    expect(cells.sort()).toEqual(Object.keys(mod.cells).sort())
  })

  it('missing tree => flat top; unknown cells dropped; empty instances removed', () => {
    const { mod } = ex('ripple_adder4')
    expect(normalizeHierarchy(undefined, mod, 'ripple_adder4').children).toEqual([])
    const bogus: HierarchyNode = {
      path: '',
      label: 't',
      module: 't',
      cells: [],
      children: [{ path: 'u', label: 'u', module: 'm', cells: ['nope'], children: [] }],
    }
    const n = normalizeHierarchy(bogus, mod, 'ripple_adder4')
    expect(n.children).toEqual([])
    expect(n.cells.length).toBe(Object.keys(mod.cells).length)
  })

  it('ripple_adder4 has 4 fa instances, sv_alu one alu_core', () => {
    expect(ex('ripple_adder4').hier.children.map((c) => `${c.label}:${c.module}`)).toEqual([
      'bit_slice[0].u_fa:fa',
      'bit_slice[1].u_fa:fa',
      'bit_slice[2].u_fa:fa',
      'bit_slice[3].u_fa:fa',
    ])
    expect(instancePaths(ex('sv_alu').hier)).toEqual(['core'])
  })
})

describe('flat designs are unchanged', () => {
  it.each(EXAMPLES.map((e) => e.name))('%s', (name) => {
    const { mod, hier } = ex(name)
    if (hier.children.length) return
    expect(netlistToElk(mod, { hierarchy: hier })).toEqual(netlistToElk(mod))
  })
})

describe('instance boxes', () => {
  it.each(['ripple_adder4', 'sv_alu'])('%s: every cell inside its box', async (name) => {
    const { mod, hier } = ex(name)
    const layout = await computeLayout(mod, { hierarchy: hier })
    expect(layout.boxes.length).toBe(hier.children.length)
    for (const inst of hier.children) {
      const box = layout.boxes.find((b) => b.path === inst.path)!
      expect(box.title).toBe(`${inst.label} : ${inst.module}`)
      for (const c of allCells(inst)) {
        const n = layout.nodes.find((x) => x.id === cellNodeId(c))!
        expect(inside(n, box), c).toBe(true)
      }
    }
    // Top-level ports are outside every box.
    for (const n of layout.nodes.filter((x) => x.kind === 'input' || x.kind === 'output'))
      for (const b of layout.boxes) expect(inside(n, b)).toBe(false)
    for (const e of layout.edges) expect(e.d).toMatch(/^M[\d.-]+,[\d.-]+L/)
  })

  it('nested boxes are inside their parent', async () => {
    const { mod, hier } = nested()
    const layout = await computeLayout(mod, { hierarchy: hier })
    const outer = layout.boxes.find((b) => b.path === 'outer')!
    expect(outer.depth).toBe(0)
    const kids = layout.boxes.filter((b) => b.depth === 1)
    expect(kids.map((b) => b.path)).toEqual(['bit_slice[0].u_fa', 'bit_slice[1].u_fa'])
    for (const k of kids) expect(inside(k, outer)).toBe(true)
  })
})

describe('collapsed blocks', () => {
  it('ripple_adder4 slice 1: pins are the nets crossing its edge', () => {
    const { mod, hier } = ex('ripple_adder4')
    const path = 'bit_slice[1].u_fa'
    const conv = netlistToElk(mod, { hierarchy: hier, collapsed: new Set([path]) })
    const b = conv.nodes.get(blockNodeId(path))
    expect(b?.kind).toBe('block')
    if (b?.kind !== 'block') return
    expect(b.title).toBe('bit_slice[1].u_fa : fa')
    expect(b.inputs.map((p) => p.label)).toEqual(['a', 'b', 'cin'])
    expect(b.outputs.map((p) => p.label)).toEqual(['cout', 'sum'])
    // Its gates are gone; the other slices still drawn as boxes.
    for (const c of hier.children[1].cells) expect(conv.nodes.has(cellNodeId(c))).toBe(false)
    expect(conv.boxes.has(boxNodeId(path))).toBe(false)
    expect(conv.boxes.size).toBe(3)
    // Every edge endpoint exists.
    const ports = new Set<string>()
    const walk = (ns: typeof conv.graph.children) =>
      ns?.forEach((n) => {
        n.ports?.forEach((p) => ports.add(p.id))
        walk(n.children)
      })
    walk(conv.graph.children)
    for (const e of conv.graph.edges!) {
      expect(ports.has(e.sources[0]), e.sources[0]).toBe(true)
      expect(ports.has(e.targets[0]), e.targets[0]).toBe(true)
    }
  })

  it('collapse all: one block per top-level instance, nested ones hidden inside', async () => {
    const { mod, hier } = nested()
    const conv = netlistToElk(mod, { hierarchy: hier, collapsed: new Set(instancePaths(hier)) })
    const blocks = [...conv.nodes.values()].filter((n) => n.kind === 'block')
    expect(blocks.map((b) => (b.kind === 'block' ? b.path : ''))).toEqual([
      'outer',
      'bit_slice[2].u_fa',
      'bit_slice[3].u_fa',
    ])
    expect([...conv.nodes.values()].some((n) => n.kind === 'cell')).toBe(false)
    const layout = await computeLayout(mod, { hierarchy: hier, collapsed: new Set(instancePaths(hier)) })
    expect(layout.boxes).toEqual([])
    expect(layout.nodes.filter((n) => n.kind === 'block')).toHaveLength(3)
  })

  it('sv_alu core collapsed: interface bus.wide becomes outputs', () => {
    const { mod, hier } = ex('sv_alu')
    const conv = netlistToElk(mod, { hierarchy: hier, collapsed: new Set(['core']) })
    const b = conv.nodes.get(blockNodeId('core'))
    if (b?.kind !== 'block') throw new Error('no block')
    expect(b.inputs.length).toBeGreaterThan(0)
    expect(b.outputs.every((p) => p.label.startsWith('bus.wide['))).toBe(true)
  })

  it('caches per collapse state', () => {
    const { mod, hier } = ex('ripple_adder4')
    const a = layoutModule(mod, { hierarchy: hier, collapsed: new Set(['x', 'y']) })
    expect(layoutModule(mod, { hierarchy: hier, collapsed: new Set(['y', 'x']) })).toBe(a)
    expect(layoutModule(mod, { hierarchy: hier })).not.toBe(a)
  })
})

describe('source lines', () => {
  it('ripple_adder4 line 9 (sum) matches gates in all 4 slices', () => {
    const { mod } = ex('ripple_adder4')
    const cells = [...cellsOnLines(mod, new Set([9]))]
    expect(cells.length).toBeGreaterThanOrEqual(4)
    expect(new Set(cells.map((c) => mod.cells[c].attributes.scopename)).size).toBe(4)
  })
  it('a line with no gates matches nothing', () => {
    expect(cellsOnLines(ex('ripple_adder4').mod, new Set([1])).size).toBe(0)
  })
})
