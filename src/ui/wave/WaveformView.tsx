// Waveform viewer: one row per signal, cycle ruler, horizontal zoom/scroll (only the visible window is
// drawn), draggable cursor with values, follow-latest, reorder (drag names) / hide, Export VCD.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { HierarchyNode, Trace, WaveformViewProps } from '../../shared/types.ts'
import {
  bitPath,
  bitSegments,
  busSegments,
  busShape,
  clockEdges,
  formatValue,
  rulerTicks,
  sampleAt,
  stateNamesFor,
  type Radix,
} from './geometry.ts'
import { waveRows } from './groups.ts'
import './WaveformView.css'

const ROW_H = 24
const RULER_H = 22
const FLAG_H = 14
const MIN_PX = 0.5
const MAX_PX = 80

export interface WaveformViewExtraProps {
  /** Shows an "Export VCD" button (the app implements it with recorder.toVcd()). */
  onExportVcd?: () => void
  /** Module tree: hierarchical signals (e.g. `bit_slice[0].u_fa.a`) are grouped under instance rows. */
  hierarchy?: HierarchyNode
  /** Phase 9: testbench checks, drawn on the ruler (green pass / red fail); clicking one jumps to it. */
  markers?: readonly WaveMarker[]
  onMarkerClick?: (m: WaveMarker) => void
}

export interface WaveMarker {
  sample: number
  pass: boolean
  /** Tooltip, e.g. "line 4: expected 4'b0100, got 4'b0000 at cycle 7". */
  label: string
  /** Opaque id for the app (e.g. the check's index). */
  id: number
}

type Layout = {
  signals: Trace['signals'] | null
  order: number[]
  hidden: Set<number>
  /** Collapsed instance groups. */
  closed: Set<string>
}

export function WaveformView({
  trace,
  fsms,
  cursor,
  onCursorChange,
  onExportVcd,
  hierarchy,
  markers,
  onMarkerClick,
}: WaveformViewProps & WaveformViewExtraProps) {
  const n = trace.samples.length
  const hasClock = trace.signals.some((s) => s.clock)
  const [px, setPx] = useState(16)
  const [radix, setRadix] = useState<Radix>('hex')
  const [scrollLeft, setScrollLeft] = useState(0)
  const [vw, setVw] = useState(600)
  // Purely visual: the row under the pointer is highlighted in both the name column and the trace.
  const [hoverRow, setHoverRow] = useState<number | null>(null)
  // Order/hidden belong to one signal list; a new design starts with the defaults.
  const [lay, setLay] = useState<Layout>({ signals: null, order: [], hidden: new Set(), closed: new Set() })
  const fresh = lay.signals === trace.signals
  const order = fresh ? lay.order : trace.signals.map((_, i) => i)
  const hidden = fresh ? lay.hidden : new Set<number>()
  const closed = fresh ? lay.closed : new Set<string>()
  const setLayout = (o: number[], h: Set<number>, c = closed) =>
    setLay({ signals: trace.signals, order: o, hidden: h, closed: c })
  const toggleGroup = (path: string) => {
    const c = new Set(closed)
    if (c.has(path)) c.delete(path)
    else c.add(path)
    setLayout(order, hidden, c)
  }

  const scrollRef = useRef<HTMLDivElement>(null)
  const dragFrom = useRef<number | null>(null)
  const cur = cursor === undefined ? n - 1 : Math.min(cursor, n - 1)
  const following = cur >= n - 1

  const names = useMemo(() => trace.signals.map((s) => stateNamesFor(s, fsms)), [trace.signals, fsms])
  const visible = order.filter((i) => !hidden.has(i))
  const rows = waveRows(trace.signals, visible, hierarchy, closed)
  const height = rows.length * ROW_H

  // Track the viewport width of the wave area.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setVw(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Follow the latest sample while the cursor is on it (e.g. while running).
  useEffect(() => {
    const el = scrollRef.current
    if (el && following) el.scrollLeft = el.scrollWidth
  }, [n, following, px])

  // Jumping to a sample outside the visible window (e.g. a check marker): scroll it into view.
  useEffect(() => {
    const el = scrollRef.current
    if (!el || following || cur < 0) return
    const x = cur * px
    if (x < el.scrollLeft || x + px > el.scrollLeft + el.clientWidth)
      el.scrollLeft = Math.max(0, x - el.clientWidth / 2)
  }, [cur, following, px])

  const total = Math.max(n * px, 1)
  const first = Math.floor(scrollLeft / px) - 1
  const last = Math.ceil((scrollLeft + vw) / px) + 1

  const zoomTo = (newPx: number, anchorX = vw / 2) => {
    const el = scrollRef.current
    const p = Math.min(MAX_PX, Math.max(MIN_PX, newPx))
    const sample = (scrollLeft + anchorX) / px
    setPx(p)
    requestAnimationFrame(() => {
      if (el) el.scrollLeft = sample * p - anchorX
    })
  }

  const zoomRef = useRef(zoomTo)
  useEffect(() => {
    zoomRef.current = zoomTo
  })

  // Ctrl/Cmd + wheel (and trackpad pinch) zooms around the pointer; plain wheel scrolls natively.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      zoomRef.current(px * Math.exp(-e.deltaY * 0.01), e.clientX - r.left)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [px])

  const scrub = (e: React.PointerEvent<Element>) => {
    if (!n) return
    const r = scrollRef.current!.getBoundingClientRect()
    onCursorChange?.(sampleAt(e.clientX - r.left + scrollLeft, px, n))
  }
  const scrubbing = useRef(false)
  const scrubHandlers = {
    onPointerDown: (e: React.PointerEvent<SVGSVGElement>) => {
      if (e.button !== 0) return
      scrubbing.current = true
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        // synthetic pointer
      }
      scrub(e)
    },
    onPointerMove: (e: React.PointerEvent<SVGSVGElement>) => scrubbing.current && scrub(e),
    onPointerUp: () => (scrubbing.current = false),
    onPointerCancel: () => (scrubbing.current = false),
  }

  const onDrop = (to: number) => {
    const from = dragFrom.current
    dragFrom.current = null
    if (from === null || from === to) return
    const o = [...order]
    const [m] = o.splice(o.indexOf(from), 1)
    o.splice(o.indexOf(to), 0, m)
    setLayout(o, hidden)
  }

  const cursorX = cur >= 0 ? cur * px + px / 2 - scrollLeft : null
  const sample = cur >= 0 ? trace.samples[cur] : null
  const ticks = rulerTicks(trace, first, last, px)
  // Failures drawn last (on top); only markers inside the drawn window.
  const visibleMarkers = (markers ?? [])
    .filter((m) => m.sample >= Math.max(0, first) && m.sample <= last && m.sample < n)
    .sort((a, b) => Number(b.pass) - Number(a.pass))

  return (
    <div className="wv-root">
      <div className="wv-toolbar">
        <span className="wv-dim">
          {n} sample{n === 1 ? '' : 's'}
          {sample ? ` · cursor #${cur} (cycle ${sample.cycle})` : ''}
        </span>
        <span
          className="wv-dim wv-caption"
          title={
            'One column per simulator action (Step, input change or reset), not real time. Step runs a ' +
            'whole clock period before it is sampled, so the clock is drawn synthetically: it rises at the ' +
            'left of each Step column (posedge registers change there) and falls in the middle (negedge ' +
            'registers change there). Arrows mark the edge the flip-flops react to.'
          }
        >
          Action samples · one column per Step or input change
          {hasClock ? '; clock edges drawn synthetically' : ''}
        </span>
        <span className="wv-spacer" />
        <span className="wv-seg">
          <button type="button" onClick={() => zoomTo(px / 1.5)} title="Zoom out (Ctrl+wheel)">
            −
          </button>
          <button type="button" onClick={() => zoomTo(px * 1.5)} title="Zoom in (Ctrl+wheel)">
            +
          </button>
          <button type="button" onClick={() => zoomTo(vw / Math.max(n, 1), 0)} title="Fit all samples">
            Fit
          </button>
        </span>
        <select value={radix} onChange={(e) => setRadix(e.target.value as Radix)} title="Bus value format">
          <option value="hex">hex</option>
          <option value="dec">dec</option>
          <option value="bin">bin</option>
        </select>
        <button
          type="button"
          className={`wv-live${following ? ' wv-on' : ''}`}
          onClick={() => onCursorChange?.(n - 1)}
          title="Follow the latest sample"
        >
          <span className="wv-live-dot" aria-hidden="true" />
          Live
        </button>
        {hidden.size > 0 && (
          <select
            value=""
            onChange={(e) => {
              const i = Number(e.target.value)
              const h = new Set(hidden)
              if (e.target.value === 'all') h.clear()
              else h.delete(i)
              setLayout(order, h)
            }}
            title="Show a hidden signal"
          >
            <option value="">{hidden.size} hidden…</option>
            {[...hidden].map((i) => (
              <option key={i} value={i}>
                show {trace.signals[i].name}
              </option>
            ))}
            <option value="all">show all</option>
          </select>
        )}
        {onExportVcd && (
          <button type="button" onClick={onExportVcd} disabled={!n} title="Download the trace as a VCD file">
            Export VCD
          </button>
        )}
      </div>

      <div className="wv-ruler-row">
        <div className="wv-names-head">
          <span>signal</span>
          <span className="wv-names-head-val">{radix}</span>
        </div>
        <svg className="wv-ruler" width={vw} height={RULER_H} {...scrubHandlers}>
          <g transform={`translate(${-scrollLeft},0)`}>
            {ticks.map((t) => (
              <g key={t.x}>
                <line
                  x1={t.x + 0.5}
                  x2={t.x + 0.5}
                  y1={t.label ? 4 : t.major ? 14 : 17}
                  y2={RULER_H}
                  className={t.label ? 'wv-tick wv-tick-label' : 'wv-tick'}
                />
                {t.label && (
                  <text x={t.x + 4} y={12} className="wv-tick-text">
                    {t.label}
                  </text>
                )}
              </g>
            ))}
          </g>
          {cursorX !== null && (
            <>
              <line
                x1={cursorX}
                x2={cursorX}
                y1={0}
                y2={RULER_H}
                className={`wv-cursor${following ? '' : ' wv-cursor-past'}`}
              />
              {sample && <CursorFlag x={cursorX} width={vw} text={`#${cur}`} past={!following} />}
            </>
          )}
          <g transform={`translate(${-scrollLeft},0)`}>
            {visibleMarkers.map((m) => {
              const x = m.sample * px + px / 2
              return (
                <path
                  key={m.id}
                  d={`M${x - 5},${RULER_H - 11} L${x + 5},${RULER_H - 11} L${x},${RULER_H - 2} Z`}
                  className={`wv-marker ${m.pass ? 'wv-marker-pass' : 'wv-marker-fail'}`}
                  onPointerDown={(e) => {
                    e.stopPropagation()
                    onMarkerClick?.(m)
                  }}
                >
                  <title>{m.label}</title>
                </path>
              )
            })}
          </g>
        </svg>
      </div>

      <div className="wv-body">
        <div className="wv-names" onPointerLeave={() => setHoverRow(null)}>
          {rows.map((r, row) => {
            const rowCls = `${row % 2 ? ' wv-row-odd' : ''}${row === hoverRow ? ' wv-row-hover' : ''}`
            if (r.kind === 'group')
              return (
                <div
                  key={`g:${r.path}`}
                  className={`wv-name wv-group${rowCls}`}
                  onPointerEnter={() => setHoverRow(row)}
                  style={{ height: ROW_H, paddingLeft: 4 + r.depth * 12 }}
                  onClick={() => toggleGroup(r.path)}
                  title={`${r.title} — ${r.count} signal${r.count === 1 ? '' : 's'}; click to ${r.open ? 'collapse' : 'expand'}`}
                >
                  <span className="wv-group-arrow">{r.open ? '▾' : '▸'}</span>
                  <span className="wv-label">{r.title}</span>
                  <span className="wv-group-count">{r.count}</span>
                </div>
              )
            const si = r.si
            const s = trace.signals[si]
            const v = sample?.values[si]
            const text = v ? formatValue(v, radix, names[si]) : ''
            return (
              <div
                key={s.name}
                className={`wv-name wv-kind-${s.kind}${rowCls}`}
                style={{ height: ROW_H, paddingLeft: r.depth ? 4 + r.depth * 12 : undefined }}
                onPointerEnter={() => setHoverRow(row)}
                draggable
                onDragStart={() => (dragFrom.current = si)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => onDrop(si)}
                title={`${s.name} (${s.kind}, ${s.width} bit${s.width > 1 ? 's' : ''}${s.clock ? `, clock: ${s.clock === 'unknown' ? 'edge not traced' : s.clock === 'both' ? 'posedge + negedge' : s.clock}` : ''}) — drag to reorder`}
              >
                <span className="wv-grip">⋮⋮</span>
                <span className="wv-label">
                  {r.label}
                  {s.width > 1 && <span className="wv-width">[{s.width - 1}:0]</span>}
                </span>
                <span
                  className={`wv-val${v?.includes('x') ? ' wv-val-x' : v && s.width === 1 ? ` wv-val-${v[0]}` : ''}`}
                >
                  {text}
                </span>
                <button
                  type="button"
                  className="wv-hide"
                  title="Hide"
                  onClick={() => setLayout(order, new Set(hidden).add(si))}
                >
                  ×
                </button>
              </div>
            )
          })}
        </div>
        <div
          className="wv-scroll"
          ref={scrollRef}
          onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}
        >
          <div style={{ width: total, height }}>
            <svg
              className="wv-waves"
              width={vw}
              height={height}
              style={{ position: 'sticky', left: 0 }}
              {...scrubHandlers}
              onPointerMove={(e) => {
                scrubHandlers.onPointerMove(e)
                const row = Math.floor((e.clientY - e.currentTarget.getBoundingClientRect().top) / ROW_H)
                setHoverRow(row >= 0 && row < rows.length ? row : null)
              }}
              onPointerLeave={() => setHoverRow(null)}
            >
              <defs>
                <pattern
                  id="wv-hatch"
                  width="6"
                  height="6"
                  patternUnits="userSpaceOnUse"
                  patternTransform="rotate(45)"
                >
                  <line x1="0" y1="0" x2="0" y2="6" className="wv-hatch-line" />
                </pattern>
              </defs>
              {rows.map((_, row) =>
                row % 2 || row === hoverRow ? (
                  <rect
                    key={`bg${row}`}
                    x={0}
                    y={row * ROW_H}
                    width={vw}
                    height={ROW_H}
                    className={row === hoverRow ? 'wv-row-bg wv-row-bg-hover' : 'wv-row-bg'}
                  />
                ) : null,
              )}
              <g transform={`translate(${-scrollLeft},0)`}>
                {ticks
                  .filter((t) => t.label)
                  .map((t) => (
                    <line
                      key={`v${t.x}`}
                      x1={t.x + 0.5}
                      x2={t.x + 0.5}
                      y1={0}
                      y2={height}
                      className="wv-vgrid"
                    />
                  ))}
                {rows.map((r, row) =>
                  r.kind === 'group' ? (
                    <rect
                      key={`g:${r.path}`}
                      className="wv-group-band"
                      x={first * px}
                      y={row * ROW_H}
                      width={(last - first) * px}
                      height={ROW_H}
                    />
                  ) : (
                    <Row
                      key={trace.signals[r.si].name}
                      trace={trace}
                      si={r.si}
                      row={row}
                      first={first}
                      last={last}
                      px={px}
                      radix={radix}
                      names={names[r.si]}
                    />
                  ),
                )}
                {visibleMarkers
                  .filter((m) => !m.pass)
                  .map((m) => (
                    <line
                      key={m.id}
                      x1={m.sample * px + px / 2}
                      x2={m.sample * px + px / 2}
                      y1={0}
                      y2={height}
                      className="wv-marker-line"
                    />
                  ))}
              </g>
              {cursorX !== null && (
                <line
                  x1={cursorX}
                  x2={cursorX}
                  y1={0}
                  y2={height}
                  className={`wv-cursor${following ? '' : ' wv-cursor-past'}`}
                />
              )}
            </svg>
          </div>
        </div>
      </div>
      {n === 0 && <div className="wv-empty">No samples yet — toggle an input or step the clock.</div>}
    </div>
  )
}

function Row({
  trace,
  si,
  row,
  first,
  last,
  px,
  radix,
  names,
}: {
  trace: Trace
  si: number
  row: number
  first: number
  last: number
  px: number
  radix: Radix
  names: Map<string, string> | null
}) {
  const top = row * ROW_H
  const sig = trace.signals[si]
  if (sig.width === 1) {
    const segs = bitSegments(trace, si, first, last, px)
    return (
      <g>
        <line x1={first * px} x2={last * px} y1={top + ROW_H} y2={top + ROW_H} className="wv-grid" />
        {segs
          .filter((s) => s.v === 'x')
          .map((s) => (
            <rect key={s.x0} x={s.x0} y={top + 3} width={s.x1 - s.x0} height={ROW_H - 6} className="wv-x" />
          ))}
        {segs
          .filter((s) => s.v === 1)
          .map((s) => (
            <rect
              key={`h${s.x0}`}
              x={s.x0}
              y={top + 3}
              width={s.x1 - s.x0}
              height={ROW_H - 6}
              className={sig.clock ? 'wv-high wv-high-clock' : 'wv-high'}
            />
          ))}
        <path d={bitPath(segs, top, ROW_H)} className={sig.clock ? 'wv-bit wv-bit-clock' : 'wv-bit'} />
        {sig.clock &&
          px >= 6 &&
          clockEdges(segs, sig.clock)
            .filter((e) => e.active)
            .map((e) => {
              const m = top + ROW_H / 2
              const d = e.rise ? -1 : 1
              return (
                <path
                  key={`e${e.x}`}
                  d={`M${e.x - 3.5},${m - 2.5 * d}L${e.x + 3.5},${m - 2.5 * d}L${e.x},${m + 3.5 * d}Z`}
                  className="wv-edge"
                >
                  <title>{e.rise ? 'rising edge (posedge)' : 'falling edge (negedge)'}</title>
                </path>
              )
            })}
      </g>
    )
  }
  const segs = busSegments(trace, si, first, last, px, radix, names)
  return (
    <g>
      <line x1={first * px} x2={last * px} y1={top + ROW_H} y2={top + ROW_H} className="wv-grid" />
      {segs.map((s) => {
        const w = s.x1 - s.x0
        const fits = w > s.text.length * 6.6 + 6
        return (
          <g key={s.x0}>
            <path
              d={busShape(s, top, ROW_H)}
              className={s.unknown ? 'wv-bus wv-bus-x' : names ? 'wv-bus wv-bus-state' : 'wv-bus'}
            />
            {fits && (
              <text x={s.x0 + 5} y={top + ROW_H / 2 + 4} className="wv-bus-text">
                {s.text}
              </text>
            )}
          </g>
        )
      })}
    </g>
  )
}

/** Small value tag pinned to the cursor line; flips to the left side near the right edge. */
function CursorFlag({
  x,
  y = (RULER_H - FLAG_H) / 2,
  width,
  text,
  past,
}: {
  x: number
  y?: number
  width: number
  text: string
  past?: boolean
}) {
  const w = Math.max(14, text.length * 6.6 + 8)
  const left = x + 4 + w > width
  const fx = left ? x - 4 - w : x + 4
  return (
    <g className={`wv-cflag${past ? ' wv-cflag-past' : ''}`}>
      <rect x={fx} y={y} width={w} height={FLAG_H} rx={3} className="wv-cflag-box" />
      <text x={fx + w / 2} y={y + FLAG_H / 2 + 3.5} textAnchor="middle" className="wv-cflag-text">
        {text}
      </text>
    </g>
  )
}
