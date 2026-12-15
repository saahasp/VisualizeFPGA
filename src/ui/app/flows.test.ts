import { describe, expect, it } from 'vitest'
import { createIce40Simulator, createSimulator } from '../../engine/sim/index.ts'
import { EXAMPLES } from '../../shared/examples.ts'
import { planFlows } from './flows.ts'
import { decodeShareHash, encodeShareHash, exampleHash } from './shareLink.ts'
import { pickHierarchy, validCollapsed } from './sourceLink.ts'

const ripple = EXAMPLES.find((e) => e.name === 'ripple_adder4')!
const auto = { frontend: 'auto' as const }

describe('planFlows: precomputed vs real runs', () => {
  it('unedited example with default options -> precomputed (every example)', () => {
    for (const ex of EXAMPLES) {
      const p = planFlows(ex.source, auto)
      expect(p.kind, ex.name).toBe('precomputed')
      if (p.kind === 'precomputed') expect(p.example.name).toBe(ex.name)
    }
  })

  it('example -> edit -> back to the unedited text', () => {
    expect(planFlows(ripple.source, auto).kind).toBe('precomputed')
    const edited = ripple.source.replace('a ^ b ^ cin', 'a ^ b')
    expect(planFlows(edited, auto).kind).toBe('real')
    expect(planFlows(ripple.source + '\n', auto).kind).toBe('real') // any byte counts
    expect(planFlows(edited.replace('a ^ b', 'a ^ b ^ cin'), auto).kind).toBe('precomputed')
  })

  it('a parser other than Auto -> real; back to Auto -> precomputed', () => {
    expect(planFlows(ripple.source, { frontend: 'slang' }).kind).toBe('real')
    expect(planFlows(ripple.source, { frontend: 'verilog' }).kind).toBe('real')
    expect(planFlows(ripple.source, auto).kind).toBe('precomputed')
  })

  it('links: #example=, and #v1 with the example source (top/frontend/collapsed)', async () => {
    const ex = await decodeShareHash(exampleHash('ripple_adder4'))
    expect(ex).toEqual({ kind: 'example', name: 'ripple_adder4' })

    const plain = await decodeShareHash(await encodeShareHash({ src: ripple.source, collapsed: ['x'] }))
    if (plain?.kind !== 'source') throw new Error('bad link')
    expect(planFlows(plain.src, { frontend: plain.frontend ?? 'auto', top: plain.top }).kind).toBe(
      'precomputed',
    )

    const withTop = await decodeShareHash(
      await encodeShareHash({ src: ripple.source, top: 'ripple_adder4', frontend: 'auto' }),
    )
    if (withTop?.kind !== 'source') throw new Error('bad link')
    expect(planFlows(withTop.src, { frontend: withTop.frontend!, top: withTop.top }).kind).toBe('precomputed')

    // Another top (here: the submodule) or a forced parser needs a real run.
    expect(planFlows(ripple.source, { frontend: 'auto', top: 'fa' }).kind).toBe('real')
    const slang = await decodeShareHash(await encodeShareHash({ src: ripple.source, frontend: 'slang' }))
    if (slang?.kind !== 'source') throw new Error('bad link')
    expect(planFlows(slang.src, { frontend: slang.frontend!, top: slang.top }).kind).toBe('real')
  })

  it('custom source -> real', () => {
    expect(planFlows('module m(input a, output y); assign y = a; endmodule', auto).kind).toBe('real')
  })
})

describe('precomputed results drive every view without tools', () => {
  it.each(EXAMPLES.map((e) => e.name))('%s: gate + iCE40 sims agree, hierarchy usable', (name) => {
    const ex = EXAMPLES.find((e) => e.name === name)!
    const p = planFlows(ex.source, auto)
    if (p.kind !== 'precomputed') throw new Error('not precomputed')
    const { synth, pnr, analysis } = p.results
    const gate = createSimulator(synth.netlist, synth.top)
    const ice = createIce40Simulator(pnr.design)
    for (const s of [gate, ice]) s.reset()
    for (let i = 0; i < 5; i++) {
      for (const port of gate.ports)
        if (port.direction === 'input' && !port.isClock) {
          const v = (i * 7 + port.name.length) % (1 << Math.min(port.width, 16))
          gate.setInput(port.name, v)
          ice.setInput(port.name, v)
        }
      gate.step()
      ice.step()
      expect(ice.getOutputs()).toEqual(gate.getOutputs())
    }
    expect(analysis.analysis.top).toBe(name)
    const h = pickHierarchy(synth, ex.source)
    expect(h.children.length).toBe(ex.hierarchy.children.length)
  })

  it('collapsed state from a link applies to the precomputed hierarchy', () => {
    const p = planFlows(ripple.source, auto)
    if (p.kind !== 'precomputed') throw new Error('not precomputed')
    const h = pickHierarchy(p.results.synth, ripple.source)
    expect([...validCollapsed(h, ['bit_slice[2].u_fa', 'nope'])]).toEqual(['bit_slice[2].u_fa'])
  })
})
