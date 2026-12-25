// Live state transition diagram of one FSM (pan/zoom like the other views).
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { currentStateIndex } from '../../shared/fsm.ts'
import type { BitId, FsmInfo, Logic, YosysModule, YosysNetlist } from '../../shared/types.ts'
import { usePanZoom } from '../render/index.ts'
import { FitIcon } from './DatapathPane.tsx'
import { buildStateGraph, layoutFsm, STATE_R, takenTransition } from './stateGraph.ts'
import { objectId, useLayout } from './useLayout.ts'

export function StatePane({
  fsm,
  mod,
  netlist,
  top,
  values,
  previousValues,
  onClose,
}: {
  fsm: FsmInfo
  mod: YosysModule<string>
  netlist: YosysNetlist
  top: string
  values: ReadonlyMap<BitId, Logic>
  previousValues?: ReadonlyMap<BitId, Logic>
  onClose?: () => void
}) {
  const run = useCallback((f: FsmInfo) => layoutFsm(f, mod), [mod])
  const { value: layout, error } = useLayout(fsm, run)
  const graph = useMemo(() => buildStateGraph(fsm, mod), [fsm, mod])

  const cur = currentStateIndex(fsm, netlist, top, values)
  const prev = previousValues ? currentStateIndex(fsm, netlist, top, previousValues) : null
  const taken = previousValues ? takenTransition(fsm, graph, prev, cur, netlist, top, previousValues) : null
  const takenLine = taken && taken.transition !== null ? taken.arc.transitions.indexOf(taken.transition) : -1
  const animKey = objectId(values)

  const fitRef = useRef<() => void>(() => {})
  const pz = usePanZoom({ minK: 0.1, maxK: 6, onResize: () => fitRef.current() })
  const { fitRect, resetInteraction } = pz
  const fit = useCallback(() => {
    if (layout) fitRect({ x: layout.x, y: layout.y, width: layout.width, height: layout.height }, 1.6)
  }, [layout, fitRect])
  useEffect(() => {
    fitRef.current = fit
  })
  useEffect(() => {
    resetInteraction()
    fit()
  }, [fit, resetInteraction])

  const curName = cur === null ? '?' : (fsm.states[cur].name ?? fsm.states[cur].code)

  return (
    <div className="fd-pane fd-states">
      <div className="fd-pane-head">
        <b>State diagram</b>
        <span className="fd-dim">
          {fsm.name} · {fsm.states.length} states · {graph.arcs.length} arcs
        </span>
        <span className="fd-state-now">
          state = <b>{curName}</b>
        </span>
        <span className="fd-spacer" />
        <button type="button" onClick={fit} title="Fit to screen">
          <FitIcon />
          <span className="fd-btn-text">Fit</span>
        </button>
        {onClose && (
          <button type="button" className="fd-icon-btn" onClick={onClose} title="Close the state diagram">
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <path d="M3 3l6 6M9 3l-6 6" />
            </svg>
          </button>
        )}
      </div>
      <div className="fd-canvas" ref={pz.containerRef}>
        {error && <div className="fd-overlay fd-err">Layout failed: {error}</div>}
        {!layout && !error && <div className="fd-overlay">Laying out states…</div>}
        {layout && (
          <svg ref={pz.svgRef} className="fd-svg" {...pz.handlers}>
            <defs>
              <marker
                id="sd-arrow"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M0,0.5 L10,5 L0,9.5 L2.5,5 z" className="sd-arrowhead" />
              </marker>
              <marker
                id="sd-arrow-hot"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M0,0.5 L10,5 L0,9.5 L2.5,5 z" className="sd-arrowhead-hot" />
              </marker>
            </defs>
            <g ref={pz.gRef}>
              {layout.arcs.map((a) => {
                const hot = taken?.arc.id === a.id
                return (
                  <g
                    key={a.id}
                    className={`sd-arc${a.isReset ? ' sd-arc-reset' : ''}${hot ? ' sd-arc-hot' : ''}`}
                  >
                    <path d={a.d} markerEnd={`url(#${hot ? 'sd-arrow-hot' : 'sd-arrow'})`} />
                    {hot && <path key={animKey} d={a.d} className="sd-pulse" />}
                    <g className="sd-label">
                      <rect
                        x={a.label.x - 2}
                        y={a.label.y - 1}
                        width={a.label.width}
                        height={a.label.height}
                        rx={4}
                      />
                      {a.lines.map((l, i) => (
                        <text
                          key={i}
                          x={a.label.x + 2}
                          y={a.label.y + 11 + i * 14}
                          className={hot && (takenLine === i || a.lines.length === 1) ? 'sd-label-hot' : ''}
                        >
                          {l}
                        </text>
                      ))}
                    </g>
                  </g>
                )
              })}
              {layout.states.map((s) => {
                const isCur = s.index === cur
                return (
                  <g
                    key={s.index}
                    className={`sd-state${isCur ? ' sd-current' : ''}`}
                    transform={`translate(${s.cx},${s.cy})`}
                  >
                    <title>{`${s.label} (code ${s.code})${s.reset ? ' — reset state' : ''}`}</title>
                    {isCur && <circle key={animKey} r={STATE_R + 6} className="sd-glow" />}
                    <circle r={STATE_R} className="sd-circle" />
                    {s.reset && <circle r={STATE_R - 5} className="sd-inner" />}
                    <text y={s.label !== s.code ? -1 : 4} textAnchor="middle" className="sd-name">
                      {s.label}
                    </text>
                    {s.label !== s.code && (
                      <text y={14} textAnchor="middle" className="sd-code">
                        {s.code}
                      </text>
                    )}
                    {s.reset && (
                      <g className="sd-reset-entry">
                        <path d={`M${-STATE_R - 46},0L${-STATE_R - 2},0`} markerEnd="url(#sd-arrow)" />
                        <text x={-STATE_R - 26} y={-6}>
                          reset
                        </text>
                      </g>
                    )}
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
