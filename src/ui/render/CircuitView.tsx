import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BitId, CircuitViewProps, Logic } from '../../shared/types.ts'
import { bitValue, logicText, valueColor } from './colors.ts'
import { layoutModule, type Layout, type PlacedNode } from './layout.ts'
import { PORT_ROW, portBitLabel } from './symbols.ts'
import { StaticNodes } from './Symbols.tsx'
import { usePanZoom } from './usePanZoom.ts'
import './CircuitView.css'

const MIN_K = 0.05
const MAX_K = 16

type LayoutState = { mod: unknown; layout?: Layout; error?: string }

/** Wires grouped by value into three <path>s: cheap to recolor, no matter how many edges. */
function Wires({ layout, values }: { layout: Layout; values: ReadonlyMap<BitId, Logic> }) {
  const groups = useMemo(() => {
    const d: Record<string, string> = { '0': '', '1': '', x: '' }
    const j: Record<string, string> = { '0': '', '1': '', x: '' }
    for (const e of layout.edges) {
      const v = String(bitValue(values, e.bit))
      d[v] += e.d
      for (const p of e.junctions) j[v] += `M${p.x - 2.5},${p.y}a2.5,2.5 0 1,0 5,0a2.5,2.5 0 1,0 -5,0`
    }
    return (['0', 'x', '1'] as const).map((v) => ({ v, d: d[v], j: j[v] }))
  }, [layout, values])
  return (
    <g>
      {groups.map(({ v, d, j }) => {
        const c = valueColor(v === 'x' ? 'x' : (Number(v) as 0 | 1))
        return (
          <g key={v} className={`cv-wire cv-wire-${v}`}>
            <path d={d} stroke={c} />
            <path d={j} fill={c} stroke="none" />
          </g>
        )
      })}
    </g>
  )
}

function PortNode({
  n,
  values,
}: {
  n: PlacedNode & { kind: 'input' | 'output' }
  values: ReadonlyMap<BitId, Logic>
}) {
  const isIn = n.kind === 'input'
  const width = n.bits.length
  return (
    <g transform={`translate(${n.x},${n.y})`} className={`cv-port cv-port-${n.kind}`}>
      {n.bits.map((bit, i) => {
        const v = bitValue(values, bit)
        const c = valueColor(v)
        const y = i * PORT_ROW
        const boxX = isIn ? n.width - 22 : 4
        return (
          <g
            key={i}
            className={isIn ? 'cv-port-bit cv-clickable' : 'cv-port-bit'}
            data-port={isIn ? n.port : undefined}
            data-bit={isIn ? i : undefined}
          >
            {isIn && <title>{`Click to toggle ${portBitLabel(n.port, width, i)}`}</title>}
            <rect
              className="cv-port-row"
              x={0.5}
              y={y + 1.5}
              width={n.width - 1}
              height={PORT_ROW - 3}
              rx={4}
            />
            <text className="cv-port-text" x={isIn ? 6 : 28} y={y + PORT_ROW / 2 + 4}>
              {portBitLabel(n.port, width, i)}
            </text>
            <rect
              x={boxX}
              y={y + 4}
              width={18}
              height={PORT_ROW - 8}
              rx={3}
              fill={c}
              className="cv-port-val"
            />
            <text className="cv-port-val-text" x={boxX + 9} y={y + PORT_ROW / 2 + 4} textAnchor="middle">
              {logicText(v)}
            </text>
          </g>
        )
      })}
    </g>
  )
}

export function CircuitView({ netlist, top, values, onEvent }: CircuitViewProps) {
  const mod = netlist.modules[top]
  const [state, setState] = useState<LayoutState>({ mod: null })
  // Selection is tied to the layout it was made in, so a new netlist starts unselected.
  const [sel, setSel] = useState<{ mod: unknown; cell: string | null }>({ mod: null, cell: null })
  const selected = sel.mod === mod ? sel.cell : null

  const onEventRef = useRef(onEvent)
  useEffect(() => {
    onEventRef.current = onEvent
  })

  // Layout once per module object (cached across mounts too).
  useEffect(() => {
    if (!mod) return
    let live = true
    layoutModule(mod).then(
      (layout) => live && setState({ mod, layout }),
      (err: unknown) => live && setState({ mod, error: err instanceof Error ? err.message : String(err) }),
    )
    return () => {
      live = false
    }
  }, [mod])

  const layout = state.mod === mod ? state.layout : undefined
  const layoutError = state.mod === mod ? state.error : undefined

  const select = (cell: string | null) => {
    setSel({ mod, cell })
    onEventRef.current?.({ type: 'selectCell', cell })
  }

  const fitRef = useRef<() => void>(() => {})
  const pz = usePanZoom({
    minK: MIN_K,
    maxK: MAX_K,
    onResize: () => fitRef.current(),
    onClick: (target) => {
      const el = target?.closest('[data-port],[data-cell]')
      const port = el?.getAttribute('data-port')
      const cell = el?.getAttribute('data-cell')
      if (port != null)
        onEventRef.current?.({ type: 'toggleInput', port, bit: Number(el!.getAttribute('data-bit')) })
      else if (cell != null) select(cell)
      else if (selected !== null) select(null)
    },
  })
  const { fitRect, resetInteraction } = pz

  const fit = useCallback(() => {
    if (layout) fitRect({ x: 0, y: 0, width: layout.width, height: layout.height }, 2)
  }, [layout, fitRect])
  useEffect(() => {
    fitRef.current = fit
  })

  // Fit when a new layout arrives.
  useEffect(() => {
    resetInteraction()
    fit()
  }, [fit, resetInteraction])

  const namedCells = useMemo(
    () =>
      new Set(
        mod
          ? Object.entries(mod.cells)
              .filter(([, c]) => !c.hide_name)
              .map(([n]) => n)
          : [],
      ),
    [mod],
  )
  const portNodes = useMemo(
    () =>
      (layout?.nodes ?? []).filter(
        (n): n is PlacedNode & { kind: 'input' | 'output' } => n.kind === 'input' || n.kind === 'output',
      ),
    [layout],
  )

  return (
    <div className="cv-root" ref={pz.containerRef}>
      {!mod && <div className="cv-overlay cv-error">Top module “{top}” not found in netlist.</div>}
      {mod && layoutError && <div className="cv-overlay cv-error">Layout failed: {layoutError}</div>}
      {mod && !layout && !layoutError && (
        <div className="cv-overlay">
          <div className="cv-spinner" />
          Laying out circuit…
        </div>
      )}
      {layout && (
        <>
          <svg ref={pz.svgRef} className="cv-svg" {...pz.handlers}>
            <g ref={pz.gRef}>
              <Wires layout={layout} values={values} />
              <StaticNodes nodes={layout.nodes} selected={selected} showCellNames={namedCells} />
              {portNodes.map((n) => (
                <PortNode key={n.id} n={n} values={values} />
              ))}
              <g className="cv-net-labels">
                {layout.labels.map((l) => (
                  <text key={l.net} x={l.x} y={l.y}>
                    {l.text}
                  </text>
                ))}
              </g>
            </g>
          </svg>
          <div className="cv-controls">
            <button type="button" onClick={() => pz.zoomCenter(1.25)} title="Zoom in">
              +
            </button>
            <button type="button" onClick={() => pz.zoomCenter(0.8)} title="Zoom out">
              −
            </button>
            <button type="button" onClick={fit} title="Fit to screen">
              Fit
            </button>
          </div>
          <div className="cv-legend">
            <span style={{ background: valueColor(1) }} /> 1 <span style={{ background: valueColor(0) }} /> 0{' '}
            <span style={{ background: valueColor('x') }} /> x
          </div>
        </>
      )}
    </div>
  )
}
