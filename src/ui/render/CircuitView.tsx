import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BitId, CircuitViewProps, HierarchyNode, Logic } from '../../shared/types.ts'
import { bitValue, logicText } from './colors.ts'
import { askBeforeDrawing, BLOCK_ROW, BOX_HEADER, GATE_LIMIT } from './graph.ts'
import { allCells, cellsOnLines, instancePaths, visibleCellCount } from './hierarchy.ts'
import {
  cancelLayout,
  collapsedKey,
  layoutModule,
  LayoutCancelled,
  type Layout,
  type PlacedBox,
  type PlacedNode,
} from './layout.ts'
import { PORT_ROW, portBitLabel } from './symbols.ts'
import { StaticNodes } from './Symbols.tsx'
import { usePanZoom } from './usePanZoom.ts'
import './CircuitView.css'

const MIN_K = 0.05
const MAX_K = 16

type LayoutState = { mod: unknown; key: unknown; layout?: Layout; error?: string }

/** Phase 6 additions (UI-only; the shared CircuitViewProps contract is unchanged). */
export interface CircuitViewHierarchyProps {
  /**
   * Normalized module tree (normalizeHierarchy). Instances are drawn as labelled boxes; absent or flat =>
   * the classic flat drawing.
   */
  hierarchy?: HierarchyNode
  /** Collapsed instance paths (controlled). */
  collapsed?: ReadonlySet<string>
  onCollapsedChange?: (collapsed: ReadonlySet<string>) => void
  /** Editor lines to link: gates from these lines are highlighted, the rest dimmed. */
  highlightLines?: ReadonlySet<number> | null
  /** An instance box was clicked (path), or the selection was cleared (null). */
  onSelectInstance?: (path: string | null) => void
  /** The empty canvas was clicked. */
  onBackgroundClick?: () => void
  /**
   * Phase 10: a timing path to light up (gate cells + nets). Takes precedence over highlightLines; a
   * collapsed instance containing a path cell lights up as a whole.
   */
  pathCells?: ReadonlySet<string> | null
  pathBits?: ReadonlySet<BitId> | null
}

const EMPTY_SET: ReadonlySet<string> = new Set()

/** CSS class suffix for a logic value (colours come from the --sig-* tokens in CircuitView.css). */
const valClass = (v: Logic) => `cv-v-${v}`

/** Expanded instance boxes (drawn under the wires). */
function Boxes({ boxes, selected }: { boxes: readonly PlacedBox[]; selected: string | null }) {
  return (
    <g className="cv-boxes">
      {boxes.map((b) => (
        <g
          key={b.id}
          className={`cv-box cv-box-d${b.depth % 3}${selected === b.path ? ' cv-selected' : ''}`}
          transform={`translate(${b.x},${b.y})`}
        >
          <rect className="cv-box-body" data-box={b.path} width={b.width} height={b.height} rx={6} />
          <g className="cv-box-head" data-box={b.path} data-toggle="">
            <title>{`${b.title} — click to collapse`}</title>
            <rect className="cv-box-head-bg" width={b.width} height={BOX_HEADER} rx={6} />
            <text className="cv-box-title" x={8} y={BOX_HEADER / 2 + 4}>
              ▾ {b.title}
            </text>
          </g>
        </g>
      ))}
    </g>
  )
}

/** A collapsed instance: one block with its boundary pins and their live values. */
function BlockNode({
  n,
  values,
  selected,
  dim,
  lit,
}: {
  n: PlacedNode & { kind: 'block' }
  values: ReadonlyMap<BitId, Logic>
  selected: boolean
  dim: boolean
  lit: boolean
}) {
  const pin = (p: (typeof n.inputs)[number], side: 'in' | 'out') => {
    const v = bitValue(values, p.bit)
    const x = side === 'in' ? 4 : n.width - 16
    return (
      <g key={`${side}${String(p.bit)}`}>
        <rect x={x} y={p.y - 6} width={12} height={12} rx={2} className={`cv-port-val ${valClass(v)}`} />
        <text
          className={`cv-port-val-text cv-block-val ${valClass(v)}`}
          x={x + 6}
          y={p.y + 3.5}
          textAnchor="middle"
        >
          {logicText(v)}
        </text>
        <text
          className="cv-block-pin"
          x={side === 'in' ? 20 : n.width - 20}
          y={p.y + 3.5}
          textAnchor={side === 'in' ? 'start' : 'end'}
        >
          {p.label}
        </text>
      </g>
    )
  }
  return (
    <g
      transform={`translate(${n.x},${n.y})`}
      className={`cv-block${selected ? ' cv-selected' : ''}${dim ? ' cv-dim' : ''}${lit ? ' cv-lit' : ''}`}
    >
      <rect className="cv-block-body" data-box={n.path} width={n.width} height={n.height} rx={6} />
      <g data-box={n.path} data-toggle="" className="cv-box-head">
        <title>{`${n.title} — click to expand`}</title>
        <rect className="cv-box-head-bg" width={n.width} height={BOX_HEADER} rx={6} />
        <text className="cv-box-title" x={8} y={BOX_HEADER / 2 + 4}>
          ▸ {n.title}
        </text>
      </g>
      <g data-box={n.path}>
        {n.inputs.map((p) => pin(p, 'in'))}
        {n.outputs.map((p) => pin(p, 'out'))}
        {!n.inputs.length && !n.outputs.length && (
          <text className="cv-block-pin" x={8} y={BOX_HEADER + 4 + BLOCK_ROW / 2 + 3.5}>
            (no connections)
          </text>
        )}
      </g>
    </g>
  )
}

/**
 * Wires grouped by value into three <path>s: cheap to recolor, no matter how many edges. Colours come from
 * CSS classes; logic-1 wires get a soft halo drawn as one extra wide translucent stroke (no SVG filter).
 */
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
      {groups.map(({ v, d, j }) => (
        <g key={v} className={`cv-wire cv-wire-${v}`}>
          {v === '1' && d && <path className="cv-wire-halo" d={d} />}
          <path className="cv-wire-line" d={d} />
          <path className="cv-wire-dot" d={j} />
        </g>
      ))}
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
              className={`cv-port-val ${valClass(v)}`}
            />
            <text
              className={`cv-port-val-text ${valClass(v)}`}
              x={boxX + 9}
              y={y + PORT_ROW / 2 + 4}
              textAnchor="middle"
            >
              {logicText(v)}
            </text>
          </g>
        )
      })}
    </g>
  )
}

export function CircuitView({
  netlist,
  top,
  values,
  onEvent,
  hierarchy,
  collapsed: collapsedProp,
  onCollapsedChange,
  highlightLines,
  onSelectInstance,
  onBackgroundClick,
  pathCells,
  pathBits,
}: CircuitViewProps & CircuitViewHierarchyProps) {
  const mod = netlist.modules[top]
  const hier = hierarchy?.children.length ? hierarchy : undefined
  // Uncontrolled fallback for the collapsed set (tied to the module object like the selection).
  const [ownCollapsed, setOwnCollapsed] = useState<{ mod: unknown; set: ReadonlySet<string> }>({
    mod: null,
    set: EMPTY_SET,
  })
  const collapsed = hier
    ? (collapsedProp ?? (ownCollapsed.mod === mod ? ownCollapsed.set : EMPTY_SET))
    : EMPTY_SET
  const setCollapsed = (next: ReadonlySet<string>) => {
    if (onCollapsedChange) onCollapsedChange(next)
    else setOwnCollapsed({ mod, set: next })
  }
  const key = `${hier ? 'h' : 'f'}|${collapsedKey(collapsed)}`
  const gateCount = useMemo(() => (mod ? visibleCellCount(mod, hier, collapsed) : 0), [mod, hier, collapsed])
  // Size guard: the user approved drawing up to `n` gates of this module.
  const [approved, setApproved] = useState<{ mod: unknown; n: number }>({ mod: null, n: 0 })
  const ask = !!mod && askBeforeDrawing(gateCount, approved.mod === mod ? approved.n : 0)
  const allCollapsed = useMemo(() => (hier ? new Set(instancePaths(hier)) : EMPTY_SET), [hier])
  const collapsedCount = useMemo(
    () => (mod && hier ? visibleCellCount(mod, hier, allCollapsed) : 0),
    [mod, hier, allCollapsed],
  )

  const [state, setState] = useState<LayoutState>({ mod: null, key: null })
  // Selection is tied to the layout it was made in, so a new netlist starts unselected.
  const [sel, setSel] = useState<{ mod: unknown; cell: string | null; inst: string | null }>({
    mod: null,
    cell: null,
    inst: null,
  })
  const selected = sel.mod === mod ? sel.cell : null
  const selectedInst = sel.mod === mod ? sel.inst : null

  const onEventRef = useRef(onEvent)
  useEffect(() => {
    onEventRef.current = onEvent
  })

  // Layout once per module object and collapse state (cached across mounts too).
  const collapsedRef = useRef(collapsed)
  useEffect(() => {
    collapsedRef.current = collapsed
  })
  useEffect(() => {
    if (!mod || ask) return
    let live = true
    let settled = false
    layoutModule(mod, { hierarchy: hier, collapsed: collapsedRef.current })
      .finally(() => (settled = true))
      .then(
        (layout) => live && setState({ mod, key, layout }),
        (err: unknown) =>
          live &&
          !(err instanceof LayoutCancelled) &&
          setState({ mod, key, error: err instanceof Error ? err.message : String(err) }),
      )
    return () => {
      live = false
      // A new design, a collapse/expand or leaving the view: stop the layout still running in the worker.
      if (!settled) cancelLayout()
    }
  }, [mod, hier, key, ask])

  // While a new collapse state is being laid out, keep showing the previous layout of the same module.
  const layout = state.mod === mod ? state.layout : undefined
  const layoutError = state.mod === mod && state.key === key ? state.error : undefined
  const laying = !!mod && !ask && !layoutError && !(state.mod === mod && state.key === key && state.layout)

  const select = (cell: string | null) => {
    setSel({ mod, cell, inst: null })
    onEventRef.current?.({ type: 'selectCell', cell })
  }
  const selectInstance = (path: string | null) => {
    if (selected !== null) onEventRef.current?.({ type: 'selectCell', cell: null })
    setSel({ mod, cell: null, inst: path })
    onSelectInstance?.(path)
  }
  const toggleCollapsed = (path: string) => {
    const next = new Set(collapsed)
    if (next.has(path)) next.delete(path)
    else next.add(path)
    setCollapsed(next)
  }

  const fitRef = useRef<() => void>(() => {})
  const pz = usePanZoom({
    minK: MIN_K,
    maxK: MAX_K,
    onResize: () => fitRef.current(),
    onClick: (target) => {
      const el = target?.closest('[data-port],[data-cell],[data-box]')
      const port = el?.getAttribute('data-port')
      const cell = el?.getAttribute('data-cell')
      const box = el?.getAttribute('data-box')
      if (port != null)
        onEventRef.current?.({ type: 'toggleInput', port, bit: Number(el!.getAttribute('data-bit')) })
      else if (cell != null) select(cell)
      else if (box != null) {
        if (el!.hasAttribute('data-toggle')) toggleCollapsed(box)
        selectInstance(box)
      } else {
        if (selected !== null) select(null)
        if (selectedInst !== null) selectInstance(null)
        onBackgroundClick?.()
      }
    },
  })
  const { fitRect, resetInteraction } = pz

  const fit = useCallback(() => {
    if (layout) fitRect({ x: 0, y: 0, width: layout.width, height: layout.height }, 2)
  }, [layout, fitRect])
  useEffect(() => {
    fitRef.current = fit
  })

  // Fit when a new design's layout arrives, or after Expand/Collapse all — not when one instance is toggled.
  const fittedMod = useRef<unknown>(null)
  const fitNext = useRef(false)
  useEffect(() => {
    if (!layout) return
    if (fittedMod.current === mod && !(fitNext.current && state.key === key)) return
    fittedMod.current = mod
    fitNext.current = false
    resetInteraction()
    fit()
  }, [fit, resetInteraction, layout, mod, state.key, key])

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
  // Source-line linking: gates from the highlighted lines; everything else is dimmed (only if any match).
  const showPath = !!pathCells?.size
  const lit = useMemo(() => {
    if (showPath) return pathCells!
    if (!mod || !highlightLines?.size) return null
    const cells = cellsOnLines(mod, highlightLines)
    return cells.size ? cells : null
  }, [mod, highlightLines, showPath, pathCells])
  const pathD = useMemo(() => {
    if (!layout || !showPath || !pathBits?.size) return ''
    return layout.edges
      .filter((e) => typeof e.bit === 'number' && pathBits.has(e.bit))
      .map((e) => e.d)
      .join('')
  }, [layout, showPath, pathBits])
  /** Collapsed blocks that contain a lit cell. */
  const litBlocks = useMemo(() => {
    const out = new Set<string>()
    if (!lit || !hier) return out
    const walk = (n: HierarchyNode) => {
      if (collapsed.has(n.path)) {
        if (allCells(n).some((c) => lit.has(c))) out.add(n.path)
        return
      }
      n.children.forEach(walk)
    }
    walk(hier)
    return out
  }, [lit, hier, collapsed])
  const blockNodes = useMemo(
    () => (layout?.nodes ?? []).filter((n): n is PlacedNode & { kind: 'block' } => n.kind === 'block'),
    [layout],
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
      {mod && !layout && !layoutError && !ask && (
        <div className="cv-overlay">
          <div className="cv-spinner" />
          Laying out {gateCount > GATE_LIMIT / 4 ? `${gateCount} gates` : 'circuit'}…
        </div>
      )}
      {ask && (
        <div className="cv-overlay cv-ask-wrap">
          <div className="cv-ask" role="dialog" aria-label="Large design">
            <div className="cv-ask-title">Large design: {gateCount} gates — draw the diagram?</div>
            <div className="cv-ask-text">
              Laying out and drawing this many gates takes a few seconds. The simulator, waveforms, FPGA and
              FSM-D views work without it.
            </div>
            <div className="cv-ask-buttons">
              {hier && collapsedCount < gateCount && (
                <button
                  type="button"
                  className="cv-ask-primary"
                  onClick={() => {
                    fitNext.current = true
                    setApproved({ mod, n: Math.max(collapsedCount, approved.mod === mod ? approved.n : 0) })
                    setCollapsed(allCollapsed)
                  }}
                >
                  Draw instances as blocks ({hier.children.length} block
                  {hier.children.length === 1 ? '' : 's'}
                  {collapsedCount ? ` + ${collapsedCount} gates` : ''})
                </button>
              )}
              <button
                type="button"
                className={hier && collapsedCount < gateCount ? undefined : 'cv-ask-primary'}
                onClick={() => {
                  fitNext.current = true
                  setApproved({ mod, n: gateCount })
                }}
              >
                Draw all {gateCount} gates
              </button>
            </div>
          </div>
        </div>
      )}
      {layout && laying && (
        <div className="cv-busy">
          <div className="cv-spinner" />
          Laying out…
        </div>
      )}
      {layout && (
        <>
          <svg ref={pz.svgRef} className="cv-svg" {...pz.handlers}>
            <g ref={pz.gRef} className={lit ? `cv-linking${showPath ? ' cv-critical' : ''}` : undefined}>
              <Boxes boxes={layout.boxes} selected={selectedInst} />
              <Wires layout={layout} values={values} />
              {pathD && <path className="cv-path-wire" d={pathD} />}
              <StaticNodes nodes={layout.nodes} selected={selected} showCellNames={namedCells} lit={lit} />
              {blockNodes.map((n) => (
                <BlockNode
                  key={n.id}
                  n={n}
                  values={values}
                  selected={selectedInst === n.path}
                  dim={!!lit && !litBlocks.has(n.path)}
                  lit={litBlocks.has(n.path)}
                />
              ))}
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
            {hier && (
              <>
                <span className="cv-controls-sep" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => {
                    fitNext.current = true
                    setCollapsed(EMPTY_SET)
                  }}
                  disabled={collapsed.size === 0}
                  title="Show the gates of every instance"
                >
                  Expand all
                </button>
                <button
                  type="button"
                  onClick={() => {
                    fitNext.current = true
                    setCollapsed(new Set(instancePaths(hier)))
                  }}
                  title="Draw every instance as one block"
                >
                  Collapse all
                </button>
              </>
            )}
          </div>
          <div className="cv-legend">
            <span className="cv-v-1" /> 1 <span className="cv-v-0" /> 0 <span className="cv-v-x" /> x
          </div>
        </>
      )}
    </div>
  )
}
