// Phase 6: module hierarchy and source-line links. Owned by the lead; change only via the lead.
// Pure module so Node scripts, the Web Worker and the UI can all use it.
//
// Where the data comes from (gate-level script in yosys.ts; facts in SPEC.md § Phase 6):
// - Yosys synthesizes each module separately, then `flatten -scopename` merges them into ONE flat module.
//   Every cell/net that came from a submodule gets the attribute `scopename` = its instance path
//   (e.g. "bit_slice[0].u_fa"). Top-level cells have no scopename.
// - Flattening leaves one `$scopeinfo` cell per instance (cell name = instance path; attributes `module`,
//   `cell_src` = where it is instantiated, `module_src` = where the module is defined, `hdlname`).
//   buildHierarchy reads them; the engine then removes them (stripMetadataCells), so netlists that reach the
//   simulator/renderer only contain ALLOWED_CELLS.
// - Cells and nets carry `src` = "design.sv:LINE.COL-LINE.COL" (several joined with "|"). Gates added
//   by flip-flop legalization have none.
import type { YosysNetlist } from './types.ts'

/** A span in design.sv, 1-based. `endLine`/`endCol` absent when Yosys gave only a start position. */
export interface SourceRange {
  line: number
  col?: number
  endLine?: number
  endCol?: number
}

/** One module instance (or the top module, path ''). */
export interface HierarchyNode {
  /** Instance path, '' for the top. Equals the `scopename` attribute of this instance's cells. */
  path: string
  /** Display label: path relative to the parent (e.g. "bit_slice[0].u_fa"); the top's module name for the top. */
  label: string
  /** Module (definition) name, without Yosys/slang uniquifying suffixes (e.g. "fa"). */
  module: string
  /** Where this instance is created (the instantiation statement). Absent for the top. */
  instanceSrc?: SourceRange
  /** Where the module is defined. */
  moduleSrc?: SourceRange
  /** Cell names (in the flat netlist) that belong directly to this instance, not to its children. */
  cells: string[]
  /** Child instances, in source order. */
  children: HierarchyNode[]
}

export const SCOPEINFO_CELL = '$scopeinfo'

/** Parse a Yosys `src` attribute. Unparseable pieces are skipped; never throws. */
export function parseSrc(attr: string | undefined): SourceRange[] {
  if (!attr) return []
  const out: SourceRange[] = []
  for (const piece of attr.split('|')) {
    const m = /:(\d+)(?:\.(\d+))?(?:-(\d+)(?:\.(\d+))?)?$/.exec(piece)
    if (!m) continue
    const r: SourceRange = { line: Number(m[1]) }
    if (m[2]) r.col = Number(m[2])
    if (m[3]) r.endLine = Number(m[3])
    if (m[4]) r.endCol = Number(m[4])
    out.push(r)
  }
  return out
}

/** Source lines (sorted, unique) covered by a `src` attribute. */
export function srcLines(attr: string | undefined): number[] {
  const lines = new Set<number>()
  for (const r of parseSrc(attr)) for (let l = r.line; l <= (r.endLine ?? r.line); l++) lines.add(l)
  return [...lines].sort((a, b) => a - b)
}

/** "fa$ripple_adder4.bit_slice[0].u_fa" (slang) / "$paramod\fa\W=4" (read_verilog) -> "fa". */
export function baseModuleName(name: string): string {
  if (name.startsWith('$paramod\\')) return name.slice(9).split('\\')[0]
  const i = name.indexOf('$', 1)
  return i > 0 ? name.slice(0, i) : name
}

/** Remove `$scopeinfo` cells (in place). Call after buildHierarchy. */
export function stripMetadataCells(netlist: YosysNetlist<string>): void {
  for (const mod of Object.values(netlist.modules))
    for (const [name, cell] of Object.entries(mod.cells))
      if (cell.type === SCOPEINFO_CELL) delete mod.cells[name]
}

/**
 * Build the instance tree of `top` from a flat netlist that still has its `$scopeinfo` cells.
 * Works for both frontends and for designs without hierarchy (just the top node).
 */
export function buildHierarchy(netlist: YosysNetlist<string>, top: string): HierarchyNode {
  const mod = netlist.modules[top]
  if (!mod) throw new Error(`buildHierarchy: module "${top}" not found`)
  const root: HierarchyNode = {
    path: '',
    label: top,
    module: top,
    moduleSrc: parseSrc(mod.attributes?.src)[0],
    cells: [],
    children: [],
  }
  const nodes = new Map<string, HierarchyNode>([['', root]])
  const scopes = Object.entries(mod.cells)
    .filter(([, c]) => c.type === SCOPEINFO_CELL && c.parameters?.TYPE !== 'blackbox')
    .map(([path, c]) => ({ path, attrs: c.attributes ?? {} }))
    .sort((a, b) => a.path.length - b.path.length) // parents before children
  /** Nearest existing ancestor of `path` (generate blocks like "bit_slice[0]" are not instances). */
  const parentOf = (path: string): HierarchyNode => {
    let p = path
    for (;;) {
      const dot = p.lastIndexOf('.')
      if (dot < 0) return root
      p = p.slice(0, dot)
      const n = nodes.get(p)
      if (n) return n
    }
  }
  for (const { path, attrs } of scopes) {
    const parent = parentOf(path)
    const node: HierarchyNode = {
      path,
      label: parent.path ? path.slice(parent.path.length + 1) : path,
      module: baseModuleName(attrs.module ?? path),
      instanceSrc: parseSrc(attrs.cell_src)[0],
      moduleSrc: parseSrc(attrs.module_src)[0],
      cells: [],
      children: [],
    }
    nodes.set(path, node)
    parent.children.push(node)
  }
  /** Deepest known scope for a cell's scopename (exact match, else nearest ancestor). */
  const scopeOf = (scopename: string | undefined): HierarchyNode => {
    if (!scopename) return root
    return nodes.get(scopename) ?? parentOf(scopename)
  }
  for (const [name, cell] of Object.entries(mod.cells)) {
    if (cell.type === SCOPEINFO_CELL) continue
    scopeOf(cell.attributes?.scopename).cells.push(name)
  }
  const pos = (n: HierarchyNode) => (n.instanceSrc ? n.instanceSrc.line * 1e6 + (n.instanceSrc.col ?? 0) : 0)
  const sortRec = (n: HierarchyNode) => {
    n.children.sort((a, b) => pos(a) - pos(b) || a.path.localeCompare(b.path, 'en', { numeric: true }))
    n.children.forEach(sortRec)
  }
  sortRec(root)
  return root
}

/** All nodes of the tree, depth-first (top first). */
export function flattenHierarchy(root: HierarchyNode): HierarchyNode[] {
  const out: HierarchyNode[] = []
  const walk = (n: HierarchyNode) => {
    out.push(n)
    n.children.forEach(walk)
  }
  walk(root)
  return out
}
