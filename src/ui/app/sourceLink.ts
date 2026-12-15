// Phase 6 glue: which module tree to draw, and which editor lines a selection points at. Pure.
import { EXAMPLES } from '../../shared/examples.ts'
import { srcLines } from '../../shared/hierarchy.ts'
import type { HierarchyNode, YosysNetlist } from '../../shared/types.ts'
import { findInstance, normalizeHierarchy } from '../render/hierarchy.ts'

/**
 * The tree to draw: the synthesis result's, else (until the engine sets it) the bundled example's when the
 * source is an unmodified example, else flat. Always normalized against the netlist.
 */
export function pickHierarchy(
  r: { netlist: YosysNetlist; top: string; hierarchy?: HierarchyNode },
  source: string,
): HierarchyNode {
  const mod = r.netlist.modules[r.top]
  const h = r.hierarchy ?? EXAMPLES.find((e) => e.name === r.top && e.source === source)?.hierarchy
  return normalizeHierarchy(h, mod, r.top)
}

/** Editor lines of a selected gate (its `src`); empty when it has none — never guessed. */
export function cellLines(netlist: YosysNetlist, top: string, cell: string | null): number[] {
  if (!cell) return []
  return srcLines(netlist.modules[top]?.cells[cell]?.attributes?.src)
}

/** Editor line of an instance's instantiation statement (none for the top). */
export function instanceLines(h: HierarchyNode, path: string | null): number[] {
  if (!path) return []
  const line = findInstance(h, path)?.instanceSrc?.line
  return line ? [line] : []
}

/** Keep only paths that exist in `h`. */
export function validCollapsed(h: HierarchyNode, paths: Iterable<string>): Set<string> {
  const out = new Set<string>()
  for (const p of paths) if (p && findInstance(h, p)) out.add(p)
  return out
}
