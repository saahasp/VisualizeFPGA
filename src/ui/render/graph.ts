// Netlist -> ELK graph conversion (pure, no layout). One ELK node per cell, per top-level port, and per
// constant use; one ELK edge per (driver, sink) pin pair of a net.
import type { ElkExtendedEdge, ElkNode, ElkPort } from 'elkjs/lib/elk-api.js'
import type { AllowedCellType, Bit, YosysModule } from '../../shared/types.ts'
import {
  CELL_SYMBOLS,
  CONST_SIZE,
  PORT_ROW,
  portBitLabel,
  portNodeWidth,
  type PinGeom,
  type SymbolGeom,
} from './symbols.ts'

export type NodeMeta =
  | { kind: 'cell'; id: string; cell: string; type: AllowedCellType; geom: SymbolGeom }
  | { kind: 'input' | 'output'; id: string; port: string; bits: Bit[] }
  /** A constant driver ('0' | '1' | 'x' | 'z'), or an undriven net (value 'x'). */
  | { kind: 'const'; id: string; value: Bit }

export interface EdgeMeta {
  id: string
  /** The net (or constant) carried by this edge; its value decides the color. */
  bit: Bit
}

export interface ElkConversion {
  graph: ElkNode
  nodes: Map<string, NodeMeta>
  edges: Map<string, EdgeMeta>
  /** Display names for nets that have a user-visible (hide_name 0) name that isn't a top-level port. */
  netLabels: Map<number, string>
}

export const cellNodeId = (cell: string) => `c:${cell}`
export const inputNodeId = (port: string) => `i:${port}`
export const outputNodeId = (port: string) => `o:${port}`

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
  'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
  'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
  'elk.layered.mergeEdges': 'false',
  'elk.padding': '[top=24,left=24,bottom=24,right=24]',
}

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

export function netlistToElk(mod: YosysModule): ElkConversion {
  const nodes = new Map<string, NodeMeta>()
  const edges = new Map<string, EdgeMeta>()
  const children: ElkNode[] = []
  const elkEdges: ElkExtendedEdge[] = []

  /** net -> ELK port id of its driver */
  const drivers = new Map<number, string>()
  /** ELK port id of each sink, with the bit it reads */
  const sinks: { portId: string; bit: Bit }[] = []

  const portNames = new Set(Object.keys(mod.ports))

  for (const [name, port] of Object.entries(mod.ports)) {
    const isOut = port.direction === 'output'
    const id = isOut ? outputNodeId(name) : inputNodeId(name)
    const width = portNodeWidth(name, port.bits.length)
    const ports: ElkPort[] = port.bits.map((bit, i) => {
      const g: PinGeom = isOut
        ? { x: 0, y: PORT_ROW * i + PORT_ROW / 2, side: 'WEST' }
        : { x: width, y: PORT_ROW * i + PORT_ROW / 2, side: 'EAST' }
      const p = pinPort(id, String(i), g)
      if (isOut) sinks.push({ portId: p.id, bit })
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

  for (const [name, cell] of Object.entries(mod.cells)) {
    const id = cellNodeId(name)
    const geom = CELL_SYMBOLS[cell.type]
    if (!geom) throw new Error(`Cannot render cell type ${cell.type} (${name})`)
    const ports: ElkPort[] = []
    for (const [pin, g] of Object.entries(geom.pins)) {
      const p = pinPort(id, pin, g)
      ports.push(p)
      const bit = cell.connections[pin]?.[0]
      if (bit === undefined) continue
      const dir = cell.port_directions[pin]
      if (dir === 'output') {
        if (typeof bit === 'number' && !drivers.has(bit)) drivers.set(bit, p.id)
      } else sinks.push({ portId: p.id, bit })
    }
    nodes.set(id, { kind: 'cell', id, cell: name, type: cell.type, geom })
    children.push({
      id,
      width: geom.width,
      height: geom.height,
      ports,
      layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
    })
  }

  let constCount = 0
  const undriven = new Map<number, string>()
  const addConst = (value: Bit): string => {
    const id = `k:${constCount++}`
    nodes.set(id, { kind: 'const', id, value })
    const p = pinPort(id, 'Y', { x: CONST_SIZE, y: CONST_SIZE / 2, side: 'EAST' })
    children.push({
      id,
      width: CONST_SIZE,
      height: CONST_SIZE,
      ports: [p],
      layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
    })
    return p.id
  }

  for (const [i, { portId, bit }] of sinks.entries()) {
    let source: string
    if (typeof bit === 'number') {
      const d = drivers.get(bit)
      if (d) source = d
      else {
        // Undriven net: one shared 'x' driver per net.
        let u = undriven.get(bit)
        if (!u) undriven.set(bit, (u = addConst('x')))
        source = u
      }
    } else {
      // Constants get their own small driver node next to each use (avoids long wires).
      source = addConst(bit)
    }
    const id = `e:${i}`
    edges.set(id, { id, bit })
    elkEdges.push({ id, sources: [source], targets: [portId] })
  }

  const netLabels = new Map<number, string>()
  for (const [name, net] of Object.entries(mod.netnames)) {
    if (net.hide_name || portNames.has(name)) continue
    net.bits.forEach((bit, i) => {
      if (typeof bit === 'number' && !netLabels.has(bit))
        netLabels.set(bit, net.bits.length === 1 ? name : portBitLabel(name, net.bits.length, i))
    })
  }

  return {
    graph: { id: 'root', layoutOptions: ROOT_OPTIONS, children, edges: elkEdges },
    nodes,
    edges,
    netLabels,
  }
}
