import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BitId, CircuitViewProps, Logic } from '../../shared/types.ts'
import { bitValue, logicText, valueColor } from './colors.ts'
import { layoutModule, type Layout, type PlacedNode } from './layout.ts'
import { PORT_ROW, portBitLabel } from './symbols.ts'
import { StaticNodes } from './Symbols.tsx'
import './CircuitView.css'

interface View {
  x: number
  y: number
  k: number
}

const MIN_K = 0.05
const MAX_K = 16
const CLICK_SLOP = 4

const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k))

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

  const containerRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const gRef = useRef<SVGGElement>(null)
  const view = useRef<View>({ x: 0, y: 0, k: 1 })
  const interacted = useRef(false)
  const raf = useRef(0)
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

  const apply = useCallback(() => {
    cancelAnimationFrame(raf.current)
    raf.current = requestAnimationFrame(() => {
      const { x, y, k } = view.current
      gRef.current?.setAttribute('transform', `translate(${x},${y}) scale(${k})`)
    })
  }, [])

  const fit = useCallback(() => {
    const el = containerRef.current
    if (!el || !layout) return
    const { width: cw, height: ch } = el.getBoundingClientRect()
    if (!cw || !ch) return
    const k = clampK(Math.min(cw / Math.max(layout.width, 1), ch / Math.max(layout.height, 1), 2) * 0.95)
    view.current = { k, x: (cw - layout.width * k) / 2, y: (ch - layout.height * k) / 2 }
    apply()
  }, [layout, apply])

  // Fit when a new layout arrives; refit on resize until the user pans/zooms.
  useEffect(() => {
    interacted.current = false
    fit()
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(() => !interacted.current && fit())
    ro.observe(el)
    return () => ro.disconnect()
  }, [fit])

  const zoomAt = useCallback(
    (px: number, py: number, factor: number) => {
      const v = view.current
      const k = clampK(v.k * factor)
      const f = k / v.k
      view.current = { k, x: px - (px - v.x) * f, y: py - (py - v.y) * f }
      interacted.current = true
      apply()
    },
    [apply],
  )

  const zoomCenter = (factor: number) => {
    const r = containerRef.current?.getBoundingClientRect()
    if (r) zoomAt(r.width / 2, r.height / 2, factor)
  }

  // Wheel needs a non-passive listener to preventDefault (React's onWheel is passive).
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = svg.getBoundingClientRect()
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
      // Pinch on trackpads arrives as ctrl+wheel with small deltas: make it more sensitive.
      const factor = Math.exp(-delta * (e.ctrlKey ? 0.01 : 0.0015))
      zoomAt(e.clientX - r.left, e.clientY - r.top, factor)
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [zoomAt, layout])

  // Pointer pan (1 pointer) + pinch zoom (2 pointers). A press that doesn't move is a click.
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef<{
    target: EventTarget | null
    sx: number
    sy: number
    moved: boolean
    pinch?: number
  }>({
    target: null,
    sx: 0,
    sy: 0,
    moved: false,
  })

  const local = (e: React.PointerEvent) => {
    const r = svgRef.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // pointer already gone (or synthetic); panning still works without capture
    }
    const p = local(e)
    pointers.current.set(e.pointerId, p)
    if (pointers.current.size === 1) gesture.current = { target: e.target, sx: p.x, sy: p.y, moved: false }
    else {
      gesture.current.moved = true
      gesture.current.pinch = undefined
    }
    containerRef.current?.classList.add('cv-dragging')
  }

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const prev = pointers.current.get(e.pointerId)
    if (!prev) return
    const p = local(e)
    const g = gesture.current
    if (pointers.current.size === 1) {
      if (!g.moved && Math.hypot(p.x - g.sx, p.y - g.sy) < CLICK_SLOP) return
      g.moved = true
      view.current.x += p.x - prev.x
      view.current.y += p.y - prev.y
      interacted.current = true
      apply()
      pointers.current.set(e.pointerId, p)
    } else {
      pointers.current.set(e.pointerId, p)
      const [a, b] = [...pointers.current.values()]
      const dist = Math.hypot(a.x - b.x, a.y - b.y)
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      if (g.pinch) zoomAt(mid.x, mid.y, dist / g.pinch)
      g.pinch = dist
    }
  }

  const select = (cell: string | null) => {
    setSel({ mod, cell })
    onEventRef.current?.({ type: 'selectCell', cell })
  }

  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!pointers.current.delete(e.pointerId)) return
    if (pointers.current.size > 0) {
      gesture.current.pinch = undefined
      return
    }
    containerRef.current?.classList.remove('cv-dragging')
    const g = gesture.current
    if (g.moved || e.type === 'pointercancel') return
    const el = (g.target as Element | null)?.closest?.('[data-port],[data-cell]')
    const port = el?.getAttribute('data-port')
    const cell = el?.getAttribute('data-cell')
    if (port != null)
      onEventRef.current?.({ type: 'toggleInput', port, bit: Number(el!.getAttribute('data-bit')) })
    else if (cell != null) select(cell)
    else if (selected !== null) select(null)
  }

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
    <div className="cv-root" ref={containerRef}>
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
          <svg
            ref={svgRef}
            className="cv-svg"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          >
            <g ref={gRef}>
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
            <button type="button" onClick={() => zoomCenter(1.25)} title="Zoom in">
              +
            </button>
            <button type="button" onClick={() => zoomCenter(0.8)} title="Zoom out">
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
