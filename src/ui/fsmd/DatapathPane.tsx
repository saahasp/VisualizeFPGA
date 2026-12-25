// FSM-D block diagram: controller(s) + word-level datapath, with live values where names map.
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { currentStateIndex } from '../../shared/fsm.ts'
import type { BitId, DesignAnalysis, Logic, RenderEvent, YosysNetlist } from '../../shared/types.ts'
import { usePanZoom, valueColor, WIRE_COLORS } from '../render/index.ts'
import { layoutAnalysis, type PlacedBlock, type PlacedEdge } from './datapath.ts'
import { formatWord, gateBitMap, wordValue, type BitMap } from './live.ts'
import { useLayout } from './useLayout.ts'

type Values = ReadonlyMap<BitId, Logic>

// Design tokens (FsmdView.css / index.css); SVG presentation attributes resolve var().
const BUS = 'var(--fd-bus)'
const UNMAPPED = 'var(--sig-idle)'

function edgeStyle(e: PlacedEdge, map: BitMap, values: Values) {
  const v = wordValue(e.bits, map, values)
  const bus = e.bits.length > 1
  let stroke = UNMAPPED
  if (v) stroke = v.includes('x') ? WIRE_COLORS.x : bus ? BUS : valueColor(v[0])
  return { stroke, width: bus ? 3 : 1.6, value: v }
}

function BlockShape({
  b,
  values,
  map,
  stateName,
}: {
  b: PlacedBlock
  values: Values
  map: BitMap
  stateName?: string
}) {
  const { width: w, height: h } = b
  const word = b.valueBits ? wordValue(b.valueBits, map, values) : null
  const wordText = word ? formatWord(word) : null
  switch (b.kind) {
    case 'input':
    case 'output':
      return (
        <>
          <rect className={`fd-port fd-port-${b.kind}`} width={w} height={h} rx={h / 2} />
          <text className="fd-port-text" x={b.kind === 'input' ? 10 : 12} y={17}>
            {b.label}
            {b.valueBits && b.valueBits.length > 1 && (
              <tspan className="fd-dim">[{b.valueBits.length - 1}:0]</tspan>
            )}
          </text>
          {wordText !== null && (
            <text
              className="fd-port-val"
              x={b.kind === 'input' ? w - 8 : w - 10}
              y={17}
              textAnchor="end"
              fill={
                word!.includes('x')
                  ? WIRE_COLORS.x
                  : b.valueBits!.length === 1
                    ? valueColor(word![0])
                    : undefined
              }
            >
              {wordText}
            </text>
          )}
        </>
      )
    case 'const':
      return (
        <>
          <rect className="fd-const" width={w} height={h} rx={3} />
          <text className="fd-const-text" x={w / 2} y={13} textAnchor="middle">
            {b.label}
          </text>
        </>
      )
    case 'alu':
      return (
        <>
          <path
            className="fd-alu"
            d={`M0,0L${w},${h * 0.28}L${w},${h * 0.72}L0,${h}L0,${h * 0.6}L${w * 0.32},${h / 2}L0,${h * 0.4}Z`}
          />
          <text className="fd-op" x={w * 0.62} y={h / 2 + 6} textAnchor="middle">
            {b.label}
          </text>
        </>
      )
    case 'mux':
      return (
        <>
          <path className="fd-mux" d={`M0,0L${w},10L${w},${h - 10}L0,${h}Z`} />
          {b.pins
            .filter((p) => p.side === 'WEST' && p.label)
            .map((p) => (
              <text key={p.id} className="fd-pin-text" x={4} y={p.y + 3}>
                {p.label}
              </text>
            ))}
        </>
      )
    case 'cmp':
      return (
        <>
          <circle className="fd-cmp" cx={w / 2} cy={h / 2} r={w / 2} />
          <text className="fd-op fd-op-sm" x={w / 2} y={h / 2 + 5} textAnchor="middle">
            {b.label}
          </text>
        </>
      )
    case 'reg':
      return (
        <>
          <rect className="fd-reg" width={w} height={h} rx={3} />
          <path className="fd-clk" d={`M0,${h - 18}l8,6l-8,6`} />
          <text className="fd-reg-name" x={w / 2} y={h / 2 - 2} textAnchor="middle">
            {b.label}
          </text>
          <text
            className="fd-reg-val"
            x={w / 2}
            y={h / 2 + 14}
            textAnchor="middle"
            fill={word?.includes('x') ? WIRE_COLORS.x : undefined}
          >
            {wordText !== null ? `= ${wordText}` : `${b.valueBits?.length ?? ''}-bit`}
          </text>
          <text className="fd-pin-text" x={4} y={21}>
            D
          </text>
          <text className="fd-pin-text" x={w - 10} y={21}>
            Q
          </text>
        </>
      )
    case 'controller':
      return (
        <>
          <rect className="fd-ctl" width={w} height={h} rx={10} />
          <text className="fd-ctl-title" x={w / 2} y={18} textAnchor="middle">
            Controller (FSM)
          </text>
          <text className="fd-ctl-state" x={w / 2} y={34} textAnchor="middle">
            state = {stateName ?? '?'}
          </text>
          {b.pins.map((p) =>
            p.label ? (
              <text
                key={p.id}
                className={`fd-ctl-pin fd-ctl-${p.role}`}
                x={p.side === 'WEST' ? 6 : w - 6}
                y={p.y + 3}
                textAnchor={p.side === 'WEST' ? 'start' : 'end'}
              >
                {p.label}
              </text>
            ) : null,
          )}
        </>
      )
    default:
      return (
        <>
          <rect className="fd-logic" width={w} height={h} rx={4} />
          <text className="fd-logic-text" x={w / 2} y={h / 2 + 4} textAnchor="middle">
            {b.label}
          </text>
        </>
      )
  }
}

export function FitIcon() {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true">
      <path d="M1 4V1h3M8 1h3v3M11 8v3H8M4 11H1V8" />
    </svg>
  )
}

export function DatapathPane({
  analysis,
  netlist,
  top,
  values,
  onOpenFsm,
  onEvent,
}: {
  analysis: DesignAnalysis
  netlist: YosysNetlist
  top: string
  values: Values
  onOpenFsm: (i: number) => void
  onEvent?: (e: RenderEvent) => void
}) {
  const { value, error } = useLayout(analysis, layoutAnalysis)
  const layout = value?.layout
  const amod = analysis.netlist.modules[analysis.top]
  const map = useMemo(() => gateBitMap(amod, netlist.modules[top]), [amod, netlist, top])

  const onEventRef = useRef(onEvent)
  const openRef = useRef(onOpenFsm)
  useEffect(() => {
    onEventRef.current = onEvent
    openRef.current = onOpenFsm
  })
  const fitRef = useRef<() => void>(() => {})
  const pz = usePanZoom({
    minK: 0.05,
    maxK: 6,
    onResize: () => fitRef.current(),
    onClick: (t) => {
      const el = t?.closest('[data-fsm],[data-port],[data-cell]')
      if (!el) return onEventRef.current?.({ type: 'selectCell', cell: null })
      const fsm = el.getAttribute('data-fsm')
      const port = el.getAttribute('data-port')
      const cell = el.getAttribute('data-cell')
      if (fsm !== null) openRef.current(Number(fsm))
      else if (port !== null) onEventRef.current?.({ type: 'toggleInput', port, bit: 0 })
      else if (cell !== null) onEventRef.current?.({ type: 'selectCell', cell })
    },
  })
  const { fitRect, resetInteraction } = pz
  const fit = useCallback(() => {
    if (layout) fitRect({ x: 0, y: 0, width: layout.width, height: layout.height }, 1.5)
  }, [layout, fitRect])
  useEffect(() => {
    fitRef.current = fit
  })
  useEffect(() => {
    resetInteraction()
    fit()
  }, [fit, resetInteraction])

  const stateNames = analysis.fsms.map((f) => {
    const i = currentStateIndex(f, netlist, top, values)
    return i === null ? undefined : (f.states[i].name ?? f.states[i].code)
  })
  const cells =
    layout?.blocks.filter((b) => !['input', 'output', 'const', 'controller'].includes(b.kind)).length ?? 0

  return (
    <div className="fd-pane fd-datapath">
      <div className="fd-pane-head">
        <b>{analysis.fsms.length ? 'Controller + datapath' : 'Datapath'}</b>
        <span className="fd-dim">
          {analysis.fsms.length} FSM{analysis.fsms.length === 1 ? '' : 's'} · {cells} datapath block
          {cells === 1 ? '' : 's'}
        </span>
        {!analysis.fsms.length && <span className="fd-note">No state machine detected</span>}
        <span className="fd-spacer" />
        <span className="fd-legend">
          <i className="fd-lg-status" /> status <i className="fd-lg-control" /> control{' '}
          <i className="fd-lg-bus" /> bus
        </span>
        <button type="button" onClick={fit} title="Fit to screen">
          <FitIcon />
          <span className="fd-btn-text">Fit</span>
        </button>
      </div>
      <div className="fd-canvas" ref={pz.containerRef}>
        {error && <div className="fd-overlay fd-err">Layout failed: {error}</div>}
        {!layout && !error && <div className="fd-overlay">Laying out datapath…</div>}
        {layout && !analysis.fsms.length && (
          <div className="fd-empty">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="4" cy="8" r="2.5" />
              <circle cx="12" cy="8" r="2.5" />
              <path d="M6.5 8h3" strokeDasharray="1.5 1.5" />
            </svg>
            <span>
              <b>Pure datapath</b>
              <span>
                No controller found, so there is no state diagram. Designs with an enumerated state register
                show their FSM here.
              </span>
            </span>
          </div>
        )}
        {layout && (
          <svg ref={pz.svgRef} className="fd-svg" {...pz.handlers}>
            <g ref={pz.gRef}>
              {layout.edges.map((e) => {
                const st = edgeStyle(e, map, values)
                const bus = e.bits.length > 1
                return (
                  <g key={e.id} className={`fd-wire fd-wire-${e.kind}`}>
                    <path
                      d={e.d}
                      stroke={e.kind === 'data' || st.stroke !== UNMAPPED ? st.stroke : undefined}
                      strokeWidth={st.width}
                    />
                    {bus && (
                      <g className="fd-buswidth">
                        <line x1={e.start.x + 9} y1={e.start.y + 5} x2={e.start.x + 15} y2={e.start.y - 5} />
                        <text x={e.start.x + 16} y={e.start.y - 6}>
                          {e.bits.length}
                        </text>
                      </g>
                    )}
                  </g>
                )
              })}
              {layout.blocks.map((b) => {
                const clickable = b.kind === 'controller' || (b.kind === 'input' && b.valueBits?.length === 1)
                return (
                  <g
                    key={b.id}
                    transform={`translate(${b.x},${b.y})`}
                    className={`fd-block fd-${b.kind}${clickable ? ' fd-clickable' : ''}`}
                    data-fsm={b.kind === 'controller' ? b.fsm : undefined}
                    data-port={b.kind === 'input' && b.valueBits?.length === 1 ? b.label : undefined}
                    data-cell={b.cell && b.kind !== 'controller' ? b.cell : undefined}
                  >
                    <title>
                      {b.kind === 'controller'
                        ? 'Controller (FSM) — click to open its state diagram'
                        : b.kind === 'input' && b.valueBits?.length === 1
                          ? `${b.label} — click to toggle`
                          : (b.type ?? b.label) + (b.cell ? `\n${b.cell}` : '')}
                    </title>
                    <BlockShape
                      b={b}
                      values={values}
                      map={map}
                      stateName={b.fsm !== undefined ? stateNames[b.fsm] : undefined}
                    />
                  </g>
                )
              })}
            </g>
          </svg>
        )}
      </div>
    </div>
  )
}
