import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import type { Bit, YosysModule } from '../../shared/types.ts'
import { cellNodeId, inputNodeId, netlistToElk, outputNodeId } from './graph.ts'
import { computeLayout, layoutModule } from './layout.ts'

/** Expected edge count: one per sink pin (cell input pin or output-port bit). */
function sinkCount(mod: YosysModule): number {
  let n = 0
  for (const p of Object.values(mod.ports)) if (p.direction === 'output') n += p.bits.length
  for (const c of Object.values(mod.cells))
    for (const [pin, dir] of Object.entries(c.port_directions))
      if (dir !== 'output') n += c.connections[pin].length
  return n
}

function constSinks(mod: YosysModule): number {
  const isConst = (b: Bit) => typeof b !== 'number'
  let n = 0
  for (const p of Object.values(mod.ports)) if (p.direction === 'output') n += p.bits.filter(isConst).length
  for (const c of Object.values(mod.cells))
    for (const [pin, dir] of Object.entries(c.port_directions))
      if (dir !== 'output') n += c.connections[pin].filter(isConst).length
  return n
}

describe.each(EXAMPLES.map((e) => [e.name, e.fixture.modules[e.name]] as const))(
  'netlistToElk(%s)',
  (_, mod) => {
    const conv = netlistToElk(mod)
    const ids = new Set(conv.graph.children!.map((n) => n.id))
    const portIds = new Set(conv.graph.children!.flatMap((n) => n.ports!.map((p) => p.id)))

    it('has one node per cell and per top-level port (+ constant drivers)', () => {
      const cells = Object.keys(mod.cells)
      const ports = Object.keys(mod.ports)
      const consts = [...conv.nodes.values()].filter((n) => n.kind === 'const').length
      expect(conv.graph.children).toHaveLength(cells.length + ports.length + consts)
      expect(consts).toBeGreaterThanOrEqual(constSinks(mod))
      for (const c of cells) expect(ids.has(cellNodeId(c)), c).toBe(true)
      for (const [p, info] of Object.entries(mod.ports))
        expect(ids.has(info.direction === 'output' ? outputNodeId(p) : inputNodeId(p)), p).toBe(true)
    })

    it('has one edge per sink pin, all endpoints existing ports', () => {
      expect(conv.graph.edges).toHaveLength(sinkCount(mod))
      for (const e of conv.graph.edges!) {
        expect(portIds.has(e.sources[0]), e.sources[0]).toBe(true)
        expect(portIds.has(e.targets[0]), e.targets[0]).toBe(true)
      }
    })

    it('connects every port bit', () => {
      const sources = new Set(conv.graph.edges!.map((e) => e.sources[0]))
      const targets = new Set(conv.graph.edges!.map((e) => e.targets[0]))
      const used = new Set<Bit>()
      for (const c of Object.values(mod.cells))
        for (const [pin, dir] of Object.entries(c.port_directions))
          if (dir !== 'output') used.add(c.connections[pin][0])
      for (const p of Object.values(mod.ports))
        if (p.direction === 'output') p.bits.forEach((b) => used.add(b))

      for (const [name, p] of Object.entries(mod.ports)) {
        p.bits.forEach((bit, i) => {
          if (p.direction === 'output')
            expect(targets.has(`${outputNodeId(name)}:${i}`), `${name}[${i}]`).toBe(true)
          else if (used.has(bit)) expect(sources.has(`${inputNodeId(name)}:${i}`), `${name}[${i}]`).toBe(true)
        })
      }
    })

    it('every cell pin is connected', () => {
      const endpoints = new Set(conv.graph.edges!.flatMap((e) => [e.sources[0], e.targets[0]]))
      for (const [name, c] of Object.entries(mod.cells))
        for (const [pin, dir] of Object.entries(c.port_directions))
          if (dir !== 'output')
            expect(endpoints.has(`${cellNodeId(name)}:${pin}`), `${name}.${pin}`).toBe(true)
    })

    it('lays out: every node placed, every edge routed', async () => {
      const layout = await computeLayout(mod)
      expect(layout.nodes).toHaveLength(conv.graph.children!.length)
      expect(layout.edges).toHaveLength(conv.graph.edges!.length)
      for (const n of layout.nodes) {
        expect(Number.isFinite(n.x) && Number.isFinite(n.y)).toBe(true)
        expect(n.x + n.width).toBeLessThanOrEqual(layout.width + 0.5)
      }
      for (const e of layout.edges) expect(e.d).toMatch(/^M[\d.-]+,[\d.-]+L/)
      // Inputs left of outputs.
      const xs = (k: string) => layout.nodes.filter((n) => n.kind === k).map((n) => n.x)
      expect(Math.max(...xs('input'))).toBeLessThan(Math.min(...xs('output')))
    })
  },
)

describe('labels and caching', () => {
  it('labels hide_name 0 internal nets (traffic_light_fsm state) and not ports', () => {
    const mod = EXAMPLES.find((e) => e.name === 'traffic_light_fsm')!.fixture.modules.traffic_light_fsm
    const conv = netlistToElk(mod)
    expect([...conv.netLabels.values()].sort()).toEqual(['state[0]', 'state[1]', 'state[2]'])
  })

  it('caches layout per module', () => {
    const mod = EXAMPLES[0].fixture.modules[EXAMPLES[0].name]
    expect(layoutModule(mod)).toBe(layoutModule(mod))
  })
})
