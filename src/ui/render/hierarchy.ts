// UI-side helpers for the module hierarchy (SPEC Phase 6): make a HierarchyNode tree consistent with the
// netlist it is drawn with, find which instance a cell belongs to, and which lines a cell came from.
import { flattenHierarchy, srcLines } from '../../shared/hierarchy.ts'
import type { HierarchyNode, YosysModule } from '../../shared/types.ts'

/** The top node only: every cell directly in the top (how flat designs are drawn). */
export function flatHierarchy(mod: YosysModule, top: string): HierarchyNode {
  return { path: '', label: top, module: top, cells: Object.keys(mod.cells), children: [] }
}

/**
 * A copy of `h` that matches `mod` exactly: cells missing from the netlist are dropped, cells the tree
 * doesn't mention go to the top, and instances left without any cell (directly or below) are removed.
 * `h` undefined => flat (top node only).
 */
export function normalizeHierarchy(
  h: HierarchyNode | undefined,
  mod: YosysModule,
  top: string,
): HierarchyNode {
  if (!h) return flatHierarchy(mod, top)
  const seen = new Set<string>()
  const copy = (n: HierarchyNode): HierarchyNode | null => {
    const cells = n.cells.filter((c) => c in mod.cells && !seen.has(c))
    cells.forEach((c) => seen.add(c))
    const children = n.children.map(copy).filter((c): c is HierarchyNode => c !== null)
    if (n.path !== '' && !cells.length && !children.length) return null
    return { ...n, cells, children }
  }
  const root = copy(h)!
  const rest = Object.keys(mod.cells).filter((c) => !seen.has(c))
  if (rest.length) root.cells = [...root.cells, ...rest]
  return root
}

/** True when the tree has at least one instance below the top. */
export const hasInstances = (h: HierarchyNode | undefined): boolean => !!h && h.children.length > 0

/** Paths of every instance below the top (what "Collapse all" collapses). */
export function instancePaths(h: HierarchyNode): string[] {
  return flattenHierarchy(h)
    .filter((n) => n.path !== '')
    .map((n) => n.path)
}

export function findInstance(h: HierarchyNode, path: string): HierarchyNode | undefined {
  return flattenHierarchy(h).find((n) => n.path === path)
}

/** cell name -> chain of instances from the top (exclusive) down to the cell's own instance. */
export function cellScopes(h: HierarchyNode): Map<string, HierarchyNode[]> {
  const out = new Map<string, HierarchyNode[]>()
  const walk = (n: HierarchyNode, chain: HierarchyNode[]) => {
    const here = n.path === '' ? chain : [...chain, n]
    for (const c of n.cells) out.set(c, here)
    for (const k of n.children) walk(k, here)
  }
  walk(h, [])
  return out
}

/** Every cell at or below `n`. */
export function allCells(n: HierarchyNode): string[] {
  return flattenHierarchy(n).flatMap((k) => k.cells)
}

/** Cells whose `src` covers at least one of `lines` (cells without src never match). */
export function cellsOnLines(mod: YosysModule, lines: ReadonlySet<number>): Set<string> {
  const out = new Set<string>()
  if (!lines.size) return out
  for (const [name, cell] of Object.entries(mod.cells))
    if (srcLines(cell.attributes?.src).some((l) => lines.has(l))) out.add(name)
  return out
}

/** "bit_slice[0].u_fa : fa" */
export const instanceTitle = (n: HierarchyNode): string => `${n.label} : ${n.module}`

/** Gates drawn for this collapse state: every cell except those inside a collapsed instance. */
export function visibleCellCount(
  mod: YosysModule,
  h: HierarchyNode | undefined,
  collapsed: ReadonlySet<string>,
): number {
  let n = Object.keys(mod.cells).length
  if (!h || !collapsed.size) return n
  const walk = (k: HierarchyNode) => {
    if (k.path !== '' && collapsed.has(k.path)) n -= allCells(k).length
    else k.children.forEach(walk)
  }
  walk(h)
  return n
}
