// Netlist -> ELK graph conversion (pure, no layout). One ELK node per cell, per top-level port, and per
// constant use; one ELK edge per (driver, sink) pin pair of a net.
// With a module hierarchy (Phase 6), every expanded instance is an ELK compound node around its cells, and
// every collapsed instance is a single block whose pins are the nets crossing its boundary.
import type { ElkExtendedEdge, ElkNode, ElkPort } from 'elkjs/lib/elk-api.js'
import type { AllowedCellType, Bit, HierarchyNode, YosysModule } from '../../shared/types.ts'
import { cellScopes, instanceTitle } from './hierarchy.ts'
import {
  CELL_SYMBOLS,
  CONST_SIZE,
  PORT_ROW,
  portBitLabel,
  portNodeWidth,
  textWidth,
  type PinGeom,
  type SymbolGeom,
} from './symbols.ts'

export type NodeMeta =
  | { kind: 'cell'; id: string; cell: string; type: AllowedCellType; geom: SymbolGeom }
  | { kind: 'input' | 'output'; id: string; port: string; bits: Bit[] }
  /** A constant driver ('0' | '1' | 'x' | 'z'), or an undriven net (value 'x'). */
  | { kind: 'const'; id: string; value: Bit }
  /** A collapsed instance. */
  | {
      kind: 'block'
      id: string
      path: string
      title: string
      inputs: BlockPin[]
      outputs: BlockPin[]
    }

/** One boundary pin of a collapsed instance; `y` is node-local. */
export interface BlockPin {
  bit: Bit
  label: string
  y: number
}

/** An expanded instance (ELK compound node). */
export interface BoxMeta {
  id: string
  path: string
  title: string
  depth: number
}

export interface HierarchyOptions {
  /** Normalized tree (normalizeHierarchy). Absent or without children => flat drawing. */
  hierarchy?: HierarchyNode
  /** Paths of collapsed instances. */
  collapsed?: ReadonlySet<string>
}

export interface EdgeMeta {
  id: string
  /** The net (or constant) carried by this edge; its value decides the color. */
  bit: Bit
}

export interface ElkConversion {
  graph: ElkNode
  nodes: Map<string, NodeMeta>
  edges: Map<string, EdgeMeta>
  /** Expanded instance boxes, by ELK node id. */
  boxes: Map<string, BoxMeta>
  /** Display names for nets that have a user-visible (hide_name 0) name that isn't a top-level port. */
  netLabels: Map<number, string>
}

export const cellNodeId = (cell: string) => `c:${cell}`
export const inputNodeId = (port: string) => `i:${port}`
export const outputNodeId = (port: string) => `o:${port}`
export const boxNodeId = (path: string) => `h:${path}`
export const blockNodeId = (path: string) => `b:${path}`

/** Box header height (title bar of an expanded instance / collapsed block). */
export const BOX_HEADER = 22
export const BLOCK_ROW = 18
const BOX_PADDING = `[top=${BOX_HEADER + 12},left=14,bottom=14,right=14]`

const ROOT_OPTIONS: Record<string, string> = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.layered.spacing.nodeNodeBetweenLayers': '48',
  'elk.layered.spacing.edgeNodeBetweenLayers': '16',
  'elk.layered.spacing.edgeEdgeBetweenLayers': '10',
  'elk.spacing.nodeNode': '28',
  'elk.spacing.edgeEdge': '10',
  'elk.spacing.edgeNode': '14',
  'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
  'elk.layered.mergeEdges': 'false',
  'elk.padding': '[top=24,left=24,bottom=24,right=24]',
}

/**
 * Phase 8: NETWORK_SIMPLEX node placement gives the tidiest drawings but its time is erratic in the browser
 * (gcd, 134 nodes: 1.3 s; cpu8, 185 nodes: 5.4 s; mult16: stack overflow) while BRANDES_KOEPF stays fast
 * (gcd 0.12 s, mult8 0.44 s). Above BIG_GRAPH_NODES also cut crossing-minimization effort (thoroughness 1).
 */
export const SIMPLEX_MAX_NODES = 100
export const BIG_GRAPH_NODES = 600

export function sizeOptions(nodeCount: number): Record<string, string> {
  if (nodeCount <= SIMPLEX_MAX_NODES) return { 'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX' }
  return {
    'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
    ...(nodeCount > BIG_GRAPH_NODES ? { 'elk.layered.thoroughness': '1' } : {}),
  }
}

/**
 * Size guard (Phase 8): above this many drawn gates the gate view asks before laying out. Measured in the
 * production build (headless Chrome): mult8 (347 gates) 0.26 s, mult16 (1534) 0.6 s, mult24 (3504) 1.3 s
 * of worker time, then ~4 / 11k / 26k SVG elements. Up to 1000 gates the drawing is ready within ~0.5 s,
 * so it isn't worth a click.
 */
export const GATE_LIMIT = 1000

/** Ask before drawing `gates` gates, when the user already approved drawing up to `approved`? */
export const askBeforeDrawing = (gates: number, approved = 0): boolean =>
  gates > Math.max(GATE_LIMIT, approved)

function pinPort(nodeId: string, pin: string, g: PinGeom): ElkPort {
  // ELK port positions are the port's top-left corner; we use zero-size ports so x/y is the pin point.
  return {
    id: `${nodeId}:${pin}`,
    x: g.x,
    y: g.y,
    width: 0,
    height: 0,
    layoutOptions: { 'elk.port.side': g.side },
  }
}

interface BlockState {
  node: HierarchyNode
  /** Children list of the block's parent (where its outside constant drivers go). */
  parent: ElkNode[]
  elk: ElkNode
  /** bit -> ELK port id */
  inputs: Map<number, string>
  outputs: Map<number, string>
}

export function netlistToElk(mod: YosysModule, opts: HierarchyOptions = {}): ElkConversion {
  const nodes = new Map<string, NodeMeta>()
  const edges = new Map<string, EdgeMeta>()
  const boxes = new Map<string, BoxMeta>()
  const children: ElkNode[] = []
  const elkEdges: ElkExtendedEdge[] = []

  const hier = opts.hierarchy?.children.length ? opts.hierarchy : undefined
  const collapsed = opts.collapsed ?? new Set<string>()
  const scopes = hier ? cellScopes(hier) : new Map<string, HierarchyNode[]>()
  /** Instance path -> the ELK children list its visible cells go into ('' = root). */
  const containers = new Map<string, ElkNode[]>([['', children]])
  const blocks = new Map<string, BlockState>()

  /** net -> ELK port id of its driver */
  const drivers = new Map<number, string>()
  /** net -> path of the collapsed block that drives it */
  const drivenBy = new Map<number, string>()
  /** ELK port id of each sink, with the bit it reads and the list its constant driver goes into */
  const sinks: { portId: string; bit: Bit; container: ElkNode[] }[] = []

  const portNames = new Set(Object.keys(mod.ports))
  const portBits = new Set<Bit>(Object.values(mod.ports).flatMap((p) => p.bits))

  for (const [name, port] of Object.entries(mod.ports)) {
    const isOut = port.direction === 'output'
    const id = isOut ? outputNodeId(name) : inputNodeId(name)
    const width = portNodeWidth(name, port.bits.length)
    const ports: ElkPort[] = port.bits.map((bit, i) => {
      const g: PinGeom = isOut
        ? { x: 0, y: PORT_ROW * i + PORT_ROW / 2, side: 'WEST' }
        : { x: width, y: PORT_ROW * i + PORT_ROW / 2, side: 'EAST' }
      const p = pinPort(id, String(i), g)
      if (isOut) sinks.push({ portId: p.id, bit, container: children })
      else if (typeof bit === 'number' && !drivers.has(bit)) drivers.set(bit, p.id)
      return p
    })
    nodes.set(id, { kind: isOut ? 'output' : 'input', id, port: name, bits: port.bits })
    children.push({
      id,
      width,
      height: PORT_ROW * port.bits.length,
      ports,
      layoutOptions: {
        'elk.portConstraints': 'FIXED_POS',
        'elk.layered.layering.layerConstraint': isOut ? 'LAST_SEPARATE' : 'FIRST_SEPARATE',
      },
    })
  }

  // Instance boxes (expanded) and blocks (collapsed; pins are added below, once known).
  const addInstances = (parent: HierarchyNode, list: ElkNode[], depth: number) => {
    for (const n of parent.children) {
      if (collapsed.has(n.path)) {
        const id = blockNodeId(n.path)
        const elk: ElkNode = { id, layoutOptions: { 'elk.portConstraints': 'FIXED_POS' } }
        list.push(elk)
        blocks.set(n.path, { node: n, parent: list, elk, inputs: new Map(), outputs: new Map() })
        continue
      }
      const id = boxNodeId(n.path)
      const elk: ElkNode = { id, children: [], layoutOptions: { 'elk.padding': BOX_PADDING } }
      list.push(elk)
      boxes.set(id, { id, path: n.path, title: instanceTitle(n), depth })
      containers.set(n.path, elk.children!)
      addInstances(n, elk.children!, depth + 1)
    }
  }
  if (hier) addInstances(hier, children, 0)

  /** Outermost collapsed instance a cell is hidden in. */
  const hiddenIn = (cell: string) => scopes.get(cell)?.find((n) => collapsed.has(n.path))
  const containerOf = (cell: string): ElkNode[] => {
    const chain = scopes.get(cell)
    return (chain?.length && containers.get(chain[chain.length - 1].path)) || children
  }
  const blockPinId = (path: string, dir: 'i' | 'o', bit: number) => `${blockNodeId(path)}:${dir}${bit}`
  const hiddenSinks: { block: BlockState; bit: Bit }[] = []

  for (const [name, cell] of Object.entries(mod.cells)) {
    const hidden = hiddenIn(name)
    if (hidden) {
      const block = blocks.get(hidden.path)!
      for (const [pin, bits] of Object.entries(cell.connections)) {
        const bit = bits[0]
        if (bit === undefined) continue
        if (cell.port_directions[pin] !== 'output') hiddenSinks.push({ block, bit })
        else if (typeof bit === 'number' && !drivers.has(bit)) {
          const id = blockPinId(hidden.path, 'o', bit)
          block.outputs.set(bit, id)
          drivers.set(bit, id)
          drivenBy.set(bit, hidden.path)
        }
      }
      continue
    }
    const id = cellNodeId(name)
    const geom = CELL_SYMBOLS[cell.type]
    if (!geom) throw new Error(`Cannot render cell type ${cell.type} (${name})`)
    const container = containerOf(name)
    const ports: ElkPort[] = []
    for (const [pin, g] of Object.entries(geom.pins)) {
      const p = pinPort(id, pin, g)
      ports.push(p)
      const bit = cell.connections[pin]?.[0]
      if (bit === undefined) continue
      const dir = cell.port_directions[pin]
      if (dir === 'output') {
        if (typeof bit === 'number' && !drivers.has(bit)) drivers.set(bit, p.id)
      } else sinks.push({ portId: p.id, bit, container })
    }
    nodes.set(id, { kind: 'cell', id, cell: name, type: cell.type, geom })
    container.push({
      id,
      width: geom.width,
      height: geom.height,
      ports,
      layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
    })
  }

  // Inputs of collapsed blocks: nets read inside, driven outside (constants stay hidden inside).
  for (const { block, bit } of hiddenSinks) {
    if (typeof bit !== 'number' || drivenBy.get(bit) === block.node.path || block.inputs.has(bit)) continue
    const id = blockPinId(block.node.path, 'i', bit)
    block.inputs.set(bit, id)
    sinks.push({ portId: id, bit, container: block.parent })
  }

  let constCount = 0
  const undriven = new Map<number, string>()
  const addConst = (value: Bit, container: ElkNode[]): string => {
    const id = `k:${constCount++}`
    nodes.set(id, { kind: 'const', id, value })
    const p = pinPort(id, 'Y', { x: CONST_SIZE, y: CONST_SIZE / 2, side: 'EAST' })
    container.push({
      id,
      width: CONST_SIZE,
      height: CONST_SIZE,
      ports: [p],
      layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
    })
    return p.id
  }

  for (const [i, { portId, bit, container }] of sinks.entries()) {
    let source: string
    if (typeof bit === 'number') {
      const d = drivers.get(bit)
      if (d) source = d
      else {
        // Undriven net: one shared 'x' driver per net.
        let u = undriven.get(bit)
        if (!u) undriven.set(bit, (u = addConst('x', children)))
        source = u
      }
    } else {
      // Constants get their own small driver node next to each use (avoids long wires).
      source = addConst(bit, container)
    }
    const id = `e:${i}`
    edges.set(id, { id, bit })
    elkEdges.push({ id, sources: [source], targets: [portId] })
  }

  if (blocks.size) {
    // Drop outputs that are only read inside the block itself.
    const used = new Set(elkEdges.map((e) => e.sources[0]))
    for (const b of blocks.values())
      for (const [bit, id] of b.outputs) if (!used.has(id)) b.outputs.delete(bit)
    finishBlocks(mod, blocks, nodes)
  }

  const netLabels = new Map<number, string>()
  /** With hierarchy, several names alias one net: prefer the outermost (fewest dots), then the shortest. */
  const rank = (name: string) => (hier ? name.split('.').length * 1000 + name.length : 0)
  const best = new Map<number, number>()
  for (const [name, net] of Object.entries(mod.netnames)) {
    if (net.hide_name || portNames.has(name)) continue
    net.bits.forEach((bit, i) => {
      if (typeof bit !== 'number' || (hier && portBits.has(bit))) return
      const r = rank(name)
      if (netLabels.has(bit) && r >= best.get(bit)!) return
      best.set(bit, r)
      netLabels.set(bit, net.bits.length === 1 ? name : portBitLabel(name, net.bits.length, i))
    })
  }

  const layoutOptions = hier
    ? {
        ...ROOT_OPTIONS,
        ...sizeOptions(nodes.size),
        'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
        'elk.json.shapeCoords': 'ROOT',
        'elk.json.edgeCoords': 'ROOT',
      }
    : { ...ROOT_OPTIONS, ...sizeOptions(nodes.size) }
  return {
    graph: { id: 'root', layoutOptions, children, edges: elkEdges },
    nodes,
    edges,
    boxes,
    netLabels,
  }
}

/** Name of a net as seen from inside instance `path` (its port name there), else its outer name. */
function pinLabeler(mod: YosysModule) {
  const names = new Map<number, string[]>()
  for (const [name, net] of Object.entries(mod.netnames)) {
    if (net.hide_name) continue
    net.bits.forEach((bit, i) => {
      if (typeof bit !== 'number') return
      const label = portBitLabel(name, net.bits.length, i)
      const list = names.get(bit)
      if (list) list.push(label)
      else names.set(bit, [label])
    })
  }
  const shortest = (xs: string[]) => xs.reduce((a, b) => (b.length < a.length ? b : a))
  return (path: string, bit: number): string => {
    const all = names.get(bit) ?? []
    const inner = all.filter((n) => n.startsWith(`${path}.`)).map((n) => n.slice(path.length + 1))
    if (inner.length) return shortest(inner)
    return all.length ? shortest(all) : `net ${bit}`
  }
}

const byLabel = (a: BlockPin, b: BlockPin) => a.label.localeCompare(b.label, 'en', { numeric: true })

/** Pins, size and ELK ports of every collapsed block. */
function finishBlocks(mod: YosysModule, blocks: Map<string, BlockState>, nodes: Map<string, NodeMeta>) {
  const label = pinLabeler(mod)
  for (const { node, elk, inputs, outputs } of blocks.values()) {
    // Port ids (`b:<path>:i<bit>` / `…:o<bit>`) were fixed when the edges were made; only geometry here.
    const pins = (m: Map<number, string>) =>
      [...m.keys()]
        .map((bit): BlockPin => ({ bit, label: label(node.path, bit), y: 0 }))
        .sort(byLabel)
        .map((p, i) => ({ ...p, y: BOX_HEADER + 4 + BLOCK_ROW * i + BLOCK_ROW / 2 }))
    const ins = pins(inputs)
    const outs = pins(outputs)
    const title = instanceTitle(node)
    const labelW = (ps: BlockPin[]) => Math.max(0, ...ps.map((p) => textWidth(p.label)))
    const width = Math.max(textWidth(title) + 30, labelW(ins) + labelW(outs) + 56, 80)
    const rows = Math.max(ins.length, outs.length, 1)
    elk.width = width
    elk.height = BOX_HEADER + 8 + BLOCK_ROW * rows
    elk.ports = [
      ...ins.map((p) => pinPort(elk.id, `i${String(p.bit)}`, { x: 0, y: p.y, side: 'WEST' })),
      ...outs.map((p) => pinPort(elk.id, `o${String(p.bit)}`, { x: width, y: p.y, side: 'EAST' })),
    ]
    nodes.set(elk.id, { kind: 'block', id: elk.id, path: node.path, title, inputs: ins, outputs: outs })
  }
}
