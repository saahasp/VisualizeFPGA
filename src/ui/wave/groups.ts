// Waveform rows grouped by module instance (Phase 6): `bit_slice[0].u_fa.a` goes under a collapsible
// "bit_slice[0].u_fa : fa" row. Pure.
import { flattenHierarchy } from '../../shared/hierarchy.ts'
import type { HierarchyNode, TraceSignal } from '../../shared/types.ts'

export type WaveRow =
  | { kind: 'group'; path: string; title: string; depth: number; open: boolean; count: number }
  /** `label`: the name relative to its group. */
  | { kind: 'signal'; si: number; depth: number; label: string }

interface Group {
  path: string
  title: string
  /** Signals and subgroups in first-appearance order. */
  items: (number | Group)[]
  count: number
}

/**
 * Display rows for `visible` (signal indices, in display order). Each signal goes under the deepest
 * instance whose path prefixes its name; a group appears where its first visible signal is, so a group's
 * signals stay together. Signals of a closed group are not returned. Without instances: one row per signal.
 */
export function waveRows(
  signals: readonly TraceSignal[],
  visible: readonly number[],
  hierarchy: HierarchyNode | undefined,
  closed: ReadonlySet<string>,
): WaveRow[] {
  const instances = hierarchy ? flattenHierarchy(hierarchy).filter((n) => n.path !== '') : []
  if (!instances.length)
    return visible.map((si) => ({ kind: 'signal', si, depth: 0, label: signals[si].name }))
  const byPath = new Map(instances.map((n) => [n.path, n]))
  /** Instance chain (outermost first) whose paths prefix `name`. */
  const chainOf = (name: string): HierarchyNode[] => {
    const out: HierarchyNode[] = []
    for (let i = name.indexOf('.'); i >= 0; i = name.indexOf('.', i + 1)) {
      const n = byPath.get(name.slice(0, i))
      if (n) out.push(n)
    }
    return out
  }
  const root: Group = { path: '', title: '', items: [], count: 0 }
  const groups = new Map<string, Group>([['', root]])
  for (const si of visible) {
    let g = root
    g.count++
    for (const n of chainOf(signals[si].name)) {
      let child = groups.get(n.path)
      if (!child) {
        child = { path: n.path, title: `${n.path} : ${n.module}`, items: [], count: 0 }
        groups.set(n.path, child)
        g.items.push(child)
      }
      g = child
      g.count++
    }
    g.items.push(si)
  }
  const rows: WaveRow[] = []
  const emit = (g: Group, depth: number) => {
    for (const it of g.items) {
      if (typeof it === 'number') {
        const name = signals[it].name
        rows.push({ kind: 'signal', si: it, depth, label: g.path ? name.slice(g.path.length + 1) : name })
        continue
      }
      const open = !closed.has(it.path)
      // Nested group titles are relative to their parent group.
      const title = g.path ? it.title.slice(g.path.length + 1) : it.title
      rows.push({ kind: 'group', path: it.path, title, depth, open, count: it.count })
      if (open) emit(it, depth + 1)
    }
  }
  emit(root, 0)
  return rows
}
