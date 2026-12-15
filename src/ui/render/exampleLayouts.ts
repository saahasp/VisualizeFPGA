// Phase 7: gate-view layouts of the bundled examples (everything expanded), made with the same ELK code
// (src/ui/render/exampleLayouts.test.ts writes them with UPDATE_LAYOUTS=1 and checks they match the
// fixtures). Each is its own small chunk, loaded only for the example on screen.
import type { Layout } from './layout.ts'

const files = import.meta.glob<Layout>('./precomputed/*.json', { import: 'default' })

/** The stored layout of example `name`, or undefined if there is none. */
export function loadExampleLayout(name: string): Promise<Layout> | undefined {
  return files[`./precomputed/${name}.json`]?.()
}
