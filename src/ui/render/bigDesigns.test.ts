// Phase 8: big designs — layout options by size, the size guard, and cancellable layouts.
import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import type { YosysCell, YosysModule } from '../../shared/types.ts'
import { ElkRunner, LayoutCancelled } from './elk.ts'
import {
  askBeforeDrawing,
  BIG_GRAPH_NODES,
  GATE_LIMIT,
  netlistToElk,
  SIMPLEX_MAX_NODES,
  sizeOptions,
} from './graph.ts'
import { instancePaths, normalizeHierarchy, visibleCellCount } from './hierarchy.ts'
import { cancelLayout, layoutModule, layoutRunning } from './layout.ts'

const PLACEMENT = 'elk.layered.nodePlacement.strategy'

/** A synthetic n-input XOR reduction tree: n-1 gates, ~log2(n) layers deep. */
function xorTree(n: number): YosysModule {
  const cells: Record<string, YosysCell> = {}
  let level = Array.from({ length: n }, (_, i) => i + 2)
  let next = n + 2
  while (level.length > 1) {
    const out: number[] = []
    for (let i = 0; i + 1 < level.length; i += 2) {
      const y = next++
      cells[`x${y}`] = {
        hide_name: 1,
        type: '$_XOR_',
        parameters: {},
        attributes: {},
        port_directions: { A: 'input', B: 'input', Y: 'output' },
        connections: { A: [level[i]], B: [level[i + 1]], Y: [y] },
      }
      out.push(y)
    }
    if (level.length % 2) out.push(level[level.length - 1])
    level = out
  }
  return {
    attributes: {},
    ports: {
      a: { direction: 'input', bits: Array.from({ length: n }, (_, i) => i + 2) },
      y: { direction: 'output', bits: [level[0]] },
    },
    cells,
    netnames: {},
  } as unknown as YosysModule
}

describe('sizeOptions', () => {
  it('keeps NETWORK_SIMPLEX for small graphs only', () => {
    expect(sizeOptions(10)[PLACEMENT]).toBe('NETWORK_SIMPLEX')
    expect(sizeOptions(SIMPLEX_MAX_NODES)[PLACEMENT]).toBe('NETWORK_SIMPLEX')
    expect(sizeOptions(SIMPLEX_MAX_NODES + 1)[PLACEMENT]).toBe('BRANDES_KOEPF')
    expect(sizeOptions(SIMPLEX_MAX_NODES + 1)['elk.layered.thoroughness']).toBeUndefined()
    expect(sizeOptions(BIG_GRAPH_NODES + 1)['elk.layered.thoroughness']).toBe('1')
  })

  it('is applied to the converted graph', () => {
    expect(netlistToElk(xorTree(4)).graph.layoutOptions![PLACEMENT]).toBe('NETWORK_SIMPLEX')
    expect(netlistToElk(xorTree(1024)).graph.layoutOptions).toMatchObject({
      [PLACEMENT]: 'BRANDES_KOEPF',
      'elk.layered.thoroughness': '1',
    })
  })

  it('big graphs lay out (no stack overflow) in reasonable time', async () => {
    const mod = xorTree(2048)
    const t = performance.now()
    const layout = await layoutModule(mod)
    expect(layout.nodes.filter((n) => n.kind === 'cell')).toHaveLength(2047)
    expect(performance.now() - t).toBeLessThan(20_000)
  })
})

describe('size guard', () => {
  it('asks above GATE_LIMIT unless the user approved that many', () => {
    expect(askBeforeDrawing(GATE_LIMIT)).toBe(false)
    expect(askBeforeDrawing(GATE_LIMIT + 1)).toBe(true)
    expect(askBeforeDrawing(3504, 3504)).toBe(false)
    expect(askBeforeDrawing(3504, 1534)).toBe(true)
  })

  it('counts only the gates outside collapsed instances', () => {
    const e = EXAMPLES.find((x) => x.name === 'ripple_adder4')!
    const mod = e.fixture.modules.ripple_adder4
    const hier = normalizeHierarchy(e.hierarchy, mod, 'ripple_adder4')
    const total = Object.keys(mod.cells).length
    expect(visibleCellCount(mod, hier, new Set())).toBe(total)
    expect(visibleCellCount(mod, undefined, new Set(['bit_slice[0].u_fa']))).toBe(total)
    expect(visibleCellCount(mod, hier, new Set(['bit_slice[0].u_fa']))).toBe(total - 5)
    expect(visibleCellCount(mod, hier, new Set(instancePaths(hier)))).toBe(total - 20)
  })
})

describe('cancellable layouts', () => {
  const tiny = { id: 'root', children: [{ id: 'a', width: 10, height: 10 }], edges: [] }

  it('ElkRunner.cancel rejects pending layouts; the runner keeps working', async () => {
    const r = new ElkRunner()
    const p = r.layout(tiny)
    expect(r.busy).toBe(true)
    r.cancel()
    await expect(p).rejects.toBeInstanceOf(LayoutCancelled)
    expect(r.busy).toBe(false)
    const out = await r.layout(tiny)
    expect(out.children?.[0].width).toBe(10)
  })

  it('a new layout cancels the running one, and a cancelled layout is not cached', async () => {
    const a = xorTree(64)
    const b = xorTree(32)
    const pa = layoutModule(a)
    expect(layoutRunning()).toBe(true)
    const pb = layoutModule(b)
    await expect(pa).rejects.toBeInstanceOf(LayoutCancelled)
    await pb
    // Asking again lays it out anew (not the rejected promise).
    const pa2 = layoutModule(a)
    expect(pa2).not.toBe(pa)
    cancelLayout()
    await expect(pa2).rejects.toBeInstanceOf(LayoutCancelled)
    const layout = await layoutModule(a)
    expect(layout.nodes.length).toBeGreaterThan(63)
    expect(layoutModule(a)).toBe(layoutModule(a))
  })
})
