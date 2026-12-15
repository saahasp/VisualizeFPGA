// Static SVG drawings of each node kind, in node-local coordinates (see symbols.ts for pin positions).
import { memo, useEffect, useMemo, useState } from 'react'
import type { AllowedCellType } from '../../shared/types.ts'
import type { PlacedNode } from './layout.ts'
import { CONST_SIZE } from './symbols.ts'

const OR_BODY = 'M6,0 Q27,0 39,15 Q27,30 6,30 Q14,15 6,0 Z'
const XOR_BODY = 'M10,0 Q29,0 39,15 Q29,30 10,30 Q18,15 10,0 Z'

function Stub({ x1, y1, x2, y2 }: { x1: number; y1: number; x2: number; y2: number }) {
  return <line className="cv-stub" x1={x1} y1={y1} x2={x2} y2={y2} />
}

function Gate2Stubs({ inX }: { inX: number }) {
  return (
    <>
      <Stub x1={0} y1={8} x2={inX} y2={8} />
      <Stub x1={0} y1={22} x2={inX} y2={22} />
      <Stub x1={38} y1={15} x2={44} y2={15} />
    </>
  )
}

function CellShape({ type }: { type: AllowedCellType }) {
  switch (type) {
    case '$_AND_':
      return (
        <>
          <Gate2Stubs inX={6} />
          <path className="cv-body" d="M6,0 H24 A15,15 0 0 1 24,30 H6 Z" />
        </>
      )
    case '$_OR_':
      return (
        <>
          <Gate2Stubs inX={12} />
          <path className="cv-body" d={OR_BODY} />
        </>
      )
    case '$_XOR_':
    case '$_XNOR_':
      return (
        <>
          <Gate2Stubs inX={12} />
          <path className="cv-body" d={XOR_BODY} />
          <path className="cv-line" d="M5,0 Q13,15 5,30" />
          {type === '$_XNOR_' && <circle className="cv-body" cx={41.5} cy={15} r={2.5} />}
        </>
      )
    case '$_NOT_':
    case '$_BUF_': {
      const not = type === '$_NOT_'
      return (
        <>
          <Stub x1={0} y1={10} x2={4} y2={10} />
          <Stub x1={not ? 31 : 28} y1={10} x2={34} y2={10} />
          <path className="cv-body" d={not ? 'M4,0 L25,10 L4,20 Z' : 'M4,0 L28,10 L4,20 Z'} />
          {not && <circle className="cv-body" cx={28} cy={10} r={3} />}
        </>
      )
    }
    case '$_MUX_':
      return (
        <>
          <Stub x1={0} y1={14} x2={4} y2={14} />
          <Stub x1={0} y1={38} x2={4} y2={38} />
          <Stub x1={28} y1={26} x2={32} y2={26} />
          <Stub x1={16} y1={46} x2={16} y2={52} />
          <path className="cv-body" d="M4,0 L28,10 L28,42 L4,52 Z" />
          <text className="cv-pin-text" x={7} y={17}>
            0
          </text>
          <text className="cv-pin-text" x={7} y={41}>
            1
          </text>
          <text className="cv-pin-text" x={13} y={44}>
            S
          </text>
        </>
      )
    case '$_DFF_P_':
    case '$_DFF_PP0_':
    case '$_DFF_PP1_': {
      const r = type !== '$_DFF_P_'
      return (
        <>
          <Stub x1={0} y1={14} x2={4} y2={14} />
          <Stub x1={0} y1={36} x2={4} y2={36} />
          <Stub x1={40} y1={14} x2={44} y2={14} />
          {r && <Stub x1={22} y1={44} x2={22} y2={50} />}
          <rect className="cv-body" x={4} y={0} width={36} height={44} rx={2} />
          <path className="cv-line" d="M4,31 L11,36 L4,41" />
          <text className="cv-pin-text" x={7} y={17}>
            D
          </text>
          <text className="cv-pin-text" x={30} y={17}>
            Q
          </text>
          {r && (
            <text className="cv-pin-text" x={19} y={41}>
              R
            </text>
          )}
          <text className="cv-type-text" x={22} y={28} textAnchor="middle">
            {type === '$_DFF_PP0_' ? 'DFF R0' : type === '$_DFF_PP1_' ? 'DFF R1' : 'DFF'}
          </text>
        </>
      )
    }
  }
}

const TYPE_NAMES: Record<AllowedCellType, string> = {
  $_BUF_: 'BUF',
  $_NOT_: 'NOT',
  $_AND_: 'AND',
  $_OR_: 'OR',
  $_XOR_: 'XOR',
  $_XNOR_: 'XNOR',
  $_MUX_: 'MUX',
  $_DFF_P_: 'DFF (posedge)',
  $_DFF_PP0_: 'DFF (posedge, async reset to 0)',
  $_DFF_PP1_: 'DFF (posedge, async set to 1)',
}

/** Nodes per chunk: one chunk renders well under a frame budget even on big designs (Phase 8). */
export const NODE_CHUNK = 300

/**
 * All node bodies. Depends only on layout + selection, so value changes never re-render it. Big layouts
 * are mounted a chunk per frame (no long main-thread task), and a selection change re-renders only the
 * chunks that contain the old or new selection.
 */
export const StaticNodes = memo(function StaticNodes({
  nodes,
  selected,
  showCellNames,
  lit,
}: {
  nodes: readonly PlacedNode[]
  selected: string | null
  showCellNames: ReadonlySet<string>
  /** Cells linked to the editor's current line; when set, every other cell is dimmed. */
  lit?: ReadonlySet<string> | null
}) {
  const chunks = useMemo(() => {
    const out: { nodes: readonly PlacedNode[]; cells: Set<string> }[] = []
    for (let i = 0; i < nodes.length; i += NODE_CHUNK) {
      const part = nodes.slice(i, i + NODE_CHUNK)
      out.push({ nodes: part, cells: new Set(part.flatMap((n) => (n.kind === 'cell' ? [n.cell] : []))) })
    }
    return out
  }, [nodes])
  const [shown, setShown] = useState<{ chunks: unknown; n: number }>({ chunks: null, n: 0 })
  const n = shown.chunks === chunks ? shown.n : 1
  useEffect(() => {
    if (n >= chunks.length) return
    const id = requestAnimationFrame(() => setShown({ chunks, n: n + 1 }))
    return () => cancelAnimationFrame(id)
  }, [chunks, n])
  return (
    <g>
      {chunks.slice(0, n).map((c, i) => (
        <NodeChunk
          key={i}
          nodes={c.nodes}
          selected={selected !== null && c.cells.has(selected) ? selected : null}
          showCellNames={showCellNames}
          lit={lit}
        />
      ))}
    </g>
  )
})

const NodeChunk = memo(function NodeChunk({
  nodes,
  selected,
  showCellNames,
  lit,
}: {
  nodes: readonly PlacedNode[]
  selected: string | null
  showCellNames: ReadonlySet<string>
  lit?: ReadonlySet<string> | null
}) {
  return (
    <g>
      {nodes.map((n) => {
        const t = `translate(${n.x},${n.y})`
        switch (n.kind) {
          case 'cell':
            return (
              <g
                key={n.id}
                transform={t}
                className={`cv-cell${selected === n.cell ? ' cv-selected' : ''}${
                  lit ? (lit.has(n.cell) ? ' cv-lit' : selected === n.cell ? '' : ' cv-dim') : ''
                }`}
                data-cell={n.cell}
              >
                <title>{`${TYPE_NAMES[n.type]} — ${n.cell}`}</title>
                <rect className="cv-hit" x={0} y={0} width={n.width} height={n.height} />
                <CellShape type={n.type} />
                {showCellNames.has(n.cell) && (
                  <text className="cv-cell-name" x={n.width / 2} y={-4} textAnchor="middle">
                    {n.cell}
                  </text>
                )}
              </g>
            )
          case 'const':
            return (
              <g key={n.id} transform={t} className="cv-const">
                <title>
                  {n.value === 'x' || n.value === 'z' ? 'undriven / unknown' : `constant ${n.value}`}
                </title>
                <rect className="cv-body" x={0} y={0} width={CONST_SIZE} height={CONST_SIZE} rx={3} />
                <text className="cv-const-text" x={CONST_SIZE / 2} y={CONST_SIZE / 2 + 4} textAnchor="middle">
                  {n.value === 'z' ? 'x' : n.value}
                </text>
              </g>
            )
          default:
            return null // port nodes are drawn by the dynamic layer (they show values)
        }
      })}
    </g>
  )
})
