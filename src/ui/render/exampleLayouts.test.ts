import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import { netlistToElk } from './graph.ts'
import { normalizeHierarchy } from './hierarchy.ts'
import { computeLayout, type Layout } from './layout.ts'
import { loadExampleLayout } from './exampleLayouts.ts'

const round = (l: Layout): Layout =>
  JSON.parse(JSON.stringify(l, (_, v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v)))

/** Run with UPDATE_LAYOUTS=1 after `npm run fixtures` (or a layout change) to rewrite precomputed/*.json. */
// No Node types in the app tsconfig: reach fs through a non-literal import, the env through import.meta.env.
interface Fs {
  mkdirSync(p: URL, o: { recursive: boolean }): void
  writeFileSync(p: URL, data: string): void
}
const nodeFs = 'node:fs'

describe.runIf(import.meta.env.UPDATE_LAYOUTS)('write precomputed example layouts', () => {
  it.each(EXAMPLES.map((e) => e.name))('%s', async (name) => {
    const ex = EXAMPLES.find((e) => e.name === name)!
    const mod = ex.fixture.modules[name]
    const layout = round(await computeLayout(mod, { hierarchy: normalizeHierarchy(ex.hierarchy, mod, name) }))
    const { mkdirSync, writeFileSync } = (await import(/* @vite-ignore */ nodeFs)) as Fs
    mkdirSync(new URL('./precomputed/', import.meta.url), { recursive: true })
    writeFileSync(new URL(`./precomputed/${name}.json`, import.meta.url), JSON.stringify(layout))
  })
})

describe.skipIf(import.meta.env.UPDATE_LAYOUTS)('precomputed example layouts match the fixtures', () => {
  it.each(EXAMPLES.map((e) => e.name))('%s', async (name) => {
    const ex = EXAMPLES.find((e) => e.name === name)!
    const mod = ex.fixture.modules[name]
    const stored = await loadExampleLayout(name)
    expect(
      stored,
      'missing: run UPDATE_LAYOUTS=1 npx vitest run src/ui/render/exampleLayouts.test.ts',
    ).toBeDefined()
    const conv = netlistToElk(mod, { hierarchy: normalizeHierarchy(ex.hierarchy, mod, name) })
    // Same nodes (with the same meaning), same boxes and same edges (same nets) as a fresh conversion.
    const ids = (xs: { id: string }[]) => xs.map((x) => x.id).sort()
    expect(ids(stored!.nodes)).toEqual([...conv.nodes.keys()].sort())
    for (const n of stored!.nodes) expect(n).toMatchObject(JSON.parse(JSON.stringify(conv.nodes.get(n.id))))
    expect(ids(stored!.boxes)).toEqual([...conv.boxes.keys()].sort())
    expect(stored!.edges.map((e) => [e.id, e.bit])).toEqual(
      [...conv.edges.values()].map((e) => [e.id, e.bit]),
    )
    for (const e of stored!.edges) expect(e.d).toMatch(/^M[\d.-]+,[\d.-]+L/)
  })

  it('unknown names have none', () => {
    expect(loadExampleLayout('nope')).toBeUndefined()
  })
})
