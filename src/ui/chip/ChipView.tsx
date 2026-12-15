// The design on an iCE40-HX1K: semantic zoom board -> chip -> tile -> logic cell, live values.
// One SVG world; each level of detail is a layer whose opacity is driven straight from the zoom factor
// (no React re-render while zooming). React re-renders only for value changes and level changes.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { BitId, ChipViewProps, Logic, PlacedDesign } from '../../shared/types.ts'
import { usePanZoom, valueColor, type View } from '../render/index.ts'
import { BoardArt, Leds, PackageLid } from './BoardArt.tsx'
import { DetailPanel, type ExplodeState } from './DetailPanel.tsx'
import { buildChipModel, PACKAGE, tileRect, WORLD, type SlotInfo } from './geometry.ts'
import { GbSlot, IoSlot, LogicCellDetail, LogicCellSlot, Routes, TileGrid, TileSkeleton } from './Tiles.tsx'
import {
  layerOpacity,
  LEVEL_START,
  ZOOM_LEVELS,
  zoomLevel,
  type LayerOpacity,
  type ZoomLevel,
} from './zoom.ts'
import './ChipView.css'

const LAYERS = [
  'lid',
  'chipLabels',
  'routes',
  'tileDetail',
  'cellDetail',
] as const satisfies readonly (keyof LayerOpacity)[]

/** Detail panel width + margins (px), kept clear when zooming into a cell. */
const PANEL_WIDTH = 350

/** Selection/focus remembered per design object, so a new design starts clean. */
type Keyed = { design: PlacedDesign | null; name: string | null }

export function ChipView({ design, values, onEvent, explodeLut }: ChipViewProps) {
  const model = useMemo(() => buildChipModel(design), [design])
  const slotsByName = useMemo(() => new Map(model.slots.map((s) => [s.cell.name, s])), [model])
  const lcSlots = useMemo(() => model.slots.filter((s) => s.cell.type === 'ICESTORM_LC'), [model])

  const [level, setLevel] = useState<ZoomLevel>('board')
  const [sel, setSel] = useState<Keyed>({ design: null, name: null })
  const [focus, setFocus] = useState<Keyed>({ design: null, name: null })
  const [exploded, setExploded] = useState<Record<string, ExplodeState>>({})
  const selected = sel.design === design ? sel.name : null
  const focused = focus.design === design ? focus.name : null

  const onEventRef = useRef(onEvent)
  useEffect(() => {
    onEventRef.current = onEvent
  })

  const layerEls = useRef<Partial<Record<keyof LayerOpacity, SVGGElement | null>>>({})
  const levelRef = useRef<ZoomLevel>('board')
  const focusRef = useRef<string | null>(null)
  const modelRef = useRef(model)
  const designRef = useRef(design)
  const pzRef = useRef<ReturnType<typeof usePanZoom> | null>(null)
  useEffect(() => {
    modelRef.current = model
    designRef.current = design
  })

  const containerSize = () => {
    const r = pzRef.current?.containerRef.current?.getBoundingClientRect()
    return { w: r?.width ?? 0, h: r?.height ?? 0 }
  }

  const onView = (v: View) => {
    const o = layerOpacity(v.k)
    for (const key of LAYERS) {
      const el = layerEls.current[key]
      if (!el) continue
      el.style.opacity = o[key].toFixed(3)
      el.style.visibility = o[key] < 0.02 ? 'hidden' : 'visible'
    }
    const lv = zoomLevel(v.k)
    if (lv !== levelRef.current) {
      levelRef.current = lv
      setLevel(lv)
    }
    // At cell zoom, the slot under the screen center is "focused" (its details show in the panel).
    let f: string | null = null
    if (lv === 'cell') {
      const { w, h } = containerSize()
      const wx = (Math.max(w - PANEL_WIDTH, w * 0.4) / 2 - v.x) / v.k // left of the detail panel
      const wy = (h / 2 - v.y) / v.k
      let best = Infinity
      for (const s of modelRef.current.slots) {
        const dx = Math.max(s.rect.x - wx, 0, wx - (s.rect.x + s.rect.width))
        const dy = Math.max(s.rect.y - wy, 0, wy - (s.rect.y + s.rect.height))
        const dist = dx + dy
        if (dist < best && dist < 80) {
          best = dist
          f = s.cell.name
        }
      }
    }
    if (f !== focusRef.current) {
      focusRef.current = f
      setFocus({ design: designRef.current, name: f })
    }
  }
  const select = (name: string | null) => {
    setSel({ design, name })
    onEventRef.current?.({ type: 'selectCell', cell: name })
  }

  /** Animate so `r` fills the view (at least zoom `minK`); `rightInset` px are kept free (detail panel). */
  const zoomToRect = (
    r: { x: number; y: number; width: number; height: number },
    minK: number,
    rightInset = 0,
  ) => {
    const { w, h } = containerSize()
    const aw = Math.max(w - rightInset, w * 0.4)
    if (!aw || !h) return
    const k = Math.min(40, Math.max(minK, Math.min(aw / r.width, h / r.height) * 0.85))
    pzRef.current!.animateTo({ k, x: aw / 2 - (r.x + r.width / 2) * k, y: h / 2 - (r.y + r.height / 2) * k })
  }
  const zoomToSlot = (s: SlotInfo) => zoomToRect(s.rect, LEVEL_START.cell * 1.25, PANEL_WIDTH)
  const zoomToTile = (x: number, y: number) => zoomToRect(tileRect(x, y), LEVEL_START.tile * 1.6)

  const onClick = (target: Element | null) => {
    const el = target?.closest('[data-port],[data-slot],[data-tile],[data-chip]')
    if (!el) {
      if (selected) select(null)
      return
    }
    const port = el.getAttribute('data-port')
    if (port != null) {
      onEventRef.current?.({ type: 'toggleInput', port, bit: Number(el.getAttribute('data-bit')) })
      return
    }
    const slot = el.getAttribute('data-slot')
    if (slot != null) {
      const s = slotsByName.get(slot)
      select(slot)
      if (s && levelRef.current !== 'cell') zoomToSlot(s)
      return
    }
    const tile = el.getAttribute('data-tile')
    if (tile != null) {
      const [x, y] = tile.split(',').map(Number)
      zoomToTile(x, y)
      return
    }
    if (el.hasAttribute('data-chip')) zoomToRect(PACKAGE, LEVEL_START.chip * 1.5)
  }

  const fitBoard = () => pzRef.current?.fitRect(WORLD)
  const pz = usePanZoom({ minK: 0.004, maxK: 40, onView, onClick, onResize: fitBoard })
  useEffect(() => {
    pzRef.current = pz
  })

  // New design: show the whole board.
  const { fitRect, resetInteraction } = pz
  useEffect(() => {
    resetInteraction()
    fitRect(WORLD)
  }, [design, fitRect, resetInteraction])

  const goLevel = (lv: ZoomLevel) => {
    const target =
      (selected && slotsByName.get(selected)) || (focused && slotsByName.get(focused)) || lcSlots[0]
    if (lv === 'board') pz.fitRect(WORLD, undefined, true)
    else if (lv === 'chip') zoomToRect(PACKAGE, LEVEL_START.chip * 1.5)
    else if (!target) return
    else if (lv === 'tile') zoomToTile(target.cell.bel.x, target.cell.bel.y)
    else zoomToSlot(target)
  }

  const explode = (init: string) => {
    if (!explodeLut) return
    setExploded((m) => ({ ...m, [init]: { status: 'loading' } }))
    explodeLut(init).then(
      (result) => setExploded((m) => ({ ...m, [init]: { status: 'done', result } })),
      (e: unknown) =>
        setExploded((m) => ({
          ...m,
          [init]: { status: 'error', message: e instanceof Error ? e.message : String(e) },
        })),
    )
  }

  const leds = useMemo(() => {
    const out: { label: string; value: Logic }[] = []
    for (const [name, p] of Object.entries(design.netlist.modules.top.ports)) {
      if (p.direction !== 'output') continue
      p.bits.forEach((b, i) =>
        out.push({ label: p.bits.length > 1 ? `${name}[${i}]` : name, value: bitVal(values, b) }),
      )
    }
    return out.slice(0, 5)
  }, [design, values])

  const panelSlot =
    (selected && slotsByName.get(selected)) ||
    (level === 'cell' && focused && slotsByName.get(focused)) ||
    null
  const u = design.utilization

  return (
    <div className="ch-root" ref={pz.containerRef}>
      <svg ref={pz.svgRef} className="ch-svg" {...pz.handlers}>
        <defs>
          <filter id="ch-glow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="180" />
          </filter>
        </defs>
        <g ref={pz.gRef}>
          <BoardArt />
          <Leds leds={leds} />
          <TileGrid model={model} />
          <g ref={(el) => void (layerEls.current.routes = el)}>
            <Routes model={model} values={values} />
          </g>
          <g ref={(el) => void (layerEls.current.chipLabels = el)} className="ch-chip-labels">
            {model.used
              .filter((t) => t.kind === 'logic')
              .map((t) => (
                <text
                  key={`${t.x},${t.y}`}
                  x={t.rect.x + 120}
                  y={t.rect.y + 160}
                  textAnchor="middle"
                  className="ch-count"
                >
                  {t.cells.length}
                </text>
              ))}
            {model.ioLabels.map((l) => {
              const isIn = l.io.direction === 'input'
              return (
                <text
                  key={`${l.text}`}
                  x={l.x}
                  y={l.y}
                  textAnchor={l.anchor}
                  className={`ch-io-label${isIn ? ' ch-clickable' : ''}`}
                  data-port={isIn ? l.io.port : undefined}
                  data-bit={isIn ? l.io.bit : undefined}
                >
                  {isIn ? '▸ ' : ''}
                  {l.text}
                </text>
              )
            })}
          </g>
          <g ref={(el) => void (layerEls.current.tileDetail = el)}>
            <TileSkeleton model={model} />
            {model.slots.map((s) =>
              s.cell.type === 'ICESTORM_LC' ? (
                <LogicCellSlot key={s.cell.name} s={s} values={values} selected={selected === s.cell.name} />
              ) : s.cell.type === 'SB_IO' ? (
                <IoSlot key={s.cell.name} s={s} values={values} selected={selected === s.cell.name} />
              ) : (
                <GbSlot key={s.cell.name} s={s} values={values} selected={selected === s.cell.name} />
              ),
            )}
          </g>
          <g ref={(el) => void (layerEls.current.cellDetail = el)}>
            {lcSlots.map((s) => (
              <LogicCellDetail key={s.cell.name} s={s} values={values} />
            ))}
          </g>
          <g ref={(el) => void (layerEls.current.lid = el)}>
            <PackageLid />
          </g>
        </g>
      </svg>

      <nav className="ch-levels" aria-label="Zoom level">
        {ZOOM_LEVELS.map((lv) => (
          <button
            key={lv}
            type="button"
            className={lv === level ? 'ch-level-on' : ''}
            onClick={() => goLevel(lv)}
            title={`Zoom to ${lv}`}
          >
            {lv[0].toUpperCase() + lv.slice(1)}
          </button>
        ))}
      </nav>
      <div className="ch-util">
        <b>{design.device}</b> · logic cells {u.logicCells} / {u.logicCellsTotal} (
        {((100 * u.logicCells) / u.logicCellsTotal).toFixed(1)}%) · IO {u.io} · tiles {model.used.length}
      </div>
      <div className="cv-controls">
        <button type="button" onClick={() => pz.zoomCenter(1.25)} title="Zoom in">
          +
        </button>
        <button type="button" onClick={() => pz.zoomCenter(0.8)} title="Zoom out">
          −
        </button>
        <button type="button" onClick={() => pz.fitRect(WORLD, undefined, true)} title="Fit board to screen">
          Fit
        </button>
      </div>
      <div className="cv-legend">
        <span style={{ background: valueColor(1) }} /> 1 <span style={{ background: valueColor(0) }} /> 0{' '}
        <span style={{ background: valueColor('x') }} /> x
      </div>
      {panelSlot && (
        <DetailPanel
          key={panelSlot.cell.name}
          s={panelSlot}
          values={values}
          explode={exploded[panelSlot.cell.cell.parameters.LUT_INIT ?? '']}
          canExplode={!!explodeLut}
          onExplode={explode}
          onToggle={(port, bit) => onEventRef.current?.({ type: 'toggleInput', port, bit })}
          onClose={() => {
            select(null)
            if (level === 'cell') goLevel('tile')
          }}
        />
      )}
    </div>
  )
}

function bitVal(values: ReadonlyMap<BitId, Logic>, b: unknown): Logic {
  if (b === '0') return 0
  if (b === '1') return 1
  return typeof b === 'number' ? (values.get(b) ?? 'x') : 'x'
}
