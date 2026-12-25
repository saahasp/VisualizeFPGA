// SVG pieces of the die: the tile grid, the slots inside tiles, routed nets. World units (see geometry.ts).
import { memo } from 'react'
import { unsimulatedShortName } from '../../shared/ice40.ts'
import type { BitId, Logic } from '../../shared/types.ts'
import { valueColor } from '../render/index.ts'
import { LC_PARTS, LC_SLOT, slotRect, T, type ChipModel, type SlotInfo } from './geometry.ts'
import { isOn, LUT_INPUTS, lutInitHex, lutOutput, lutRows, pinValue } from './lc.ts'

type Values = ReadonlyMap<BitId, Logic>

/** Static tile grid: kind + used highlight. */
export const TileGrid = memo(function TileGrid({ model }: { model: ChipModel }) {
  return (
    <g className="ch-grid">
      <rect
        className="ch-die"
        x={model.tiles[0].rect.x - 30}
        y={model.tiles[model.tiles.length - 1].rect.y - 30}
        width={T * 14 + 60}
        height={T * 18 + 60}
      />
      <rect
        className="ch-die-ring"
        x={model.tiles[0].rect.x - 18}
        y={model.tiles[model.tiles.length - 1].rect.y - 18}
        width={T * 14 + 36}
        height={T * 18 + 36}
      />
      {/* soft halo behind used tiles (a wide non-scaling stroke: cheap at any zoom) */}
      {model.tiles.map((t) =>
        t.kind === 'empty' || !t.cells.length ? null : (
          <rect
            key={`h${t.x},${t.y}`}
            className={`ch-tile-halo ch-halo-${t.kind}`}
            x={t.rect.x + 6}
            y={t.rect.y + 6}
            width={T - 12}
            height={T - 12}
            rx={10}
          />
        ),
      )}
      {model.tiles.map((t) =>
        t.kind === 'empty' ? null : (
          <rect
            key={`${t.x},${t.y}`}
            className={`ch-tile ch-tile-${t.kind}${t.cells.length ? ' ch-used' : ''}${t.unsimulated.length ? ' ch-unsim' : ''}`}
            x={t.rect.x + 6}
            y={t.rect.y + 6}
            width={T - 12}
            height={T - 12}
            rx={10}
            data-tile={`${t.x},${t.y}`}
          >
            <title>
              {`${t.kind} tile X${t.x} Y${t.y}${t.cells.length ? ` — ${t.cells.length} cell(s)` : ''}` +
                (t.unsimulated.length
                  ? ` — used by ${unsimulatedShortName(t.unsimulated)} (not simulated)`
                  : '')}
            </title>
          </rect>
        ),
      )}
    </g>
  )
})

/** Tile-level skeleton for every tile: header label + empty slot outlines (one path; cheap). */
export const TileSkeleton = memo(function TileSkeleton({ model }: { model: ChipModel }) {
  const used = new Set(model.slots.map((s) => `${s.cell.bel.x},${s.cell.bel.y},${s.cell.bel.slot}`))
  let d = ''
  const outline = (x: number, y: number, slot: string) => {
    if (used.has(`${x},${y},${slot}`)) return
    const r = slotRect(x, y, slot)
    d += `M${r.x},${r.y}h${r.width}v${r.height}h${-r.width}z`
  }
  for (const t of model.tiles) {
    if (t.kind === 'logic') for (let i = 0; i < 8; i++) outline(t.x, t.y, `lc${i}`)
    if (t.kind === 'io') ['io0', 'io1'].forEach((s) => outline(t.x, t.y, s))
  }
  return (
    <g className="ch-skeleton">
      <path className="ch-slot-empty" d={d} />
      {model.tiles.map((t) =>
        t.kind === 'empty' ? null : (
          <text key={`${t.x},${t.y}`} className="ch-tile-label" x={t.rect.x + 12} y={t.rect.y + 19}>
            {t.kind === 'ram' ? `RAM  X${t.x} Y${t.y}` : `X${t.x} Y${t.y}`}
            {t.kind === 'logic' && t.cells.length ? `  ·  ${t.cells.length}/8 LC` : ''}
          </text>
        ),
      )}
    </g>
  )
})

/** Routed nets, grouped by (value, global) into a few paths. */
export function Routes({ model, values }: { model: ChipModel; values: Values }) {
  const groups = new Map<string, string>()
  for (const r of model.routes) {
    const v = values.get(r.bit) ?? 'x'
    const k = `${v}${r.global ? 'g' : ''}`
    groups.set(k, (groups.get(k) ?? '') + r.d)
  }
  return (
    <g className="ch-routes">
      {[...groups].map(([k, d]) => (
        <path
          key={k}
          d={d}
          stroke={valueColor(k[0] === 'x' ? 'x' : (Number(k[0]) as 0 | 1))}
          className={k.endsWith('g') ? 'ch-route ch-route-global' : 'ch-route'}
        />
      ))}
    </g>
  )
}

const dot = (cx: number, cy: number, v: Logic, connected: boolean, r = 2.4) => (
  <circle
    cx={cx}
    cy={cy}
    r={r}
    className={connected ? 'ch-pin' : 'ch-pin ch-pin-nc'}
    fill={connected ? valueColor(v) : 'none'}
  />
)

/** One ICESTORM_LC slot at tile zoom: LUT, carry and DFF parts (used ones lit), pins colored by value. */
export function LogicCellSlot({ s, values, selected }: { s: SlotInfo; values: Values; selected: boolean }) {
  const c = s.cell.cell
  const { lut, carry, dff, inputY, lutOutY, out, pins, pinY } = LC_PARTS
  const ins = LUT_INPUTS.map((p) => pinValue(c, p, values))
  const dffOn = isOn(c, 'DFF_ENABLE')
  const carryOn = isOn(c, 'CARRY_ENABLE')
  const o = pinValue(c, 'O', values)
  // The LUT matters when its output is used (O directly, via the DFF, or LO); I1/I2 may feed only the carry.
  const lutUsed = o.connected || !!c.connections.LO?.length
  const lutV = lutOutput(
    c.parameters.LUT_INIT ?? '0'.repeat(16),
    ins.map((p) => p.value),
  )
  const lutColor = lutUsed ? valueColor(lutV) : undefined
  return (
    <g
      transform={`translate(${s.rect.x},${s.rect.y})`}
      className={`ch-lc${selected ? ' ch-selected' : ''}`}
      data-slot={s.cell.name}
    >
      <title>{`${s.cell.name}\n${s.cell.bel.slot} @ X${s.cell.bel.x} Y${s.cell.bel.y}`}</title>
      <rect className="ch-slot" width={LC_SLOT.width} height={LC_SLOT.height} rx={3} />
      <text className="ch-slot-name" x={3} y={8}>
        {s.cell.bel.slot}
      </text>
      {/* input stubs + pins */}
      {ins.map((p, i) => (
        <g key={i}>
          <line
            className="ch-wire"
            x1={6}
            y1={inputY[i]}
            x2={lut.x}
            y2={inputY[i]}
            stroke={p.connected ? valueColor(p.value) : undefined}
          />
          {dot(6, inputY[i], p.value, p.connected)}
        </g>
      ))}
      <rect className={`ch-part${lutUsed ? ' ch-on' : ''}`} {...lut} rx={2} />
      <text className="ch-part-text" x={lut.x + lut.width / 2} y={lut.y + 12} textAnchor="middle">
        LUT4
      </text>
      {/* LUT -> DFF (or -> O when bypassed) */}
      <path
        className="ch-wire"
        d={
          dffOn
            ? `M${lut.x + lut.width},${lutOutY}H${dff.x}`
            : `M${lut.x + lut.width},${lutOutY}H${out.x - 3}V${out.y}`
        }
        stroke={lutColor}
      />
      <rect className={`ch-part${carryOn ? ' ch-on' : ''}`} {...carry} rx={2} />
      <text
        className="ch-part-text ch-small"
        x={carry.x + carry.width / 2}
        y={carry.y + 8}
        textAnchor="middle"
      >
        C
      </text>
      <rect className={`ch-part${dffOn ? ' ch-on' : ''}`} {...dff} rx={2} />
      <path className="ch-clk" d={`M${dff.x},${dff.y + dff.height - 9}l5,4l-5,4`} />
      <text className="ch-part-text" x={dff.x + dff.width / 2} y={dff.y + 12} textAnchor="middle">
        DFF
      </text>
      {dffOn && (
        <line
          className="ch-wire"
          x1={dff.x + dff.width}
          y1={out.y}
          x2={out.x}
          y2={out.y}
          stroke={valueColor(o.value)}
        />
      )}
      {dot(out.x, out.y, o.value, o.connected, 2.8)}
      {carryOn && (
        <>
          {dotPin(c, 'CIN', pins.CIN, pinY, values)}
          {dotPin(c, 'COUT', pins.COUT, pinY, values)}
        </>
      )}
      {dffOn && (
        <>
          {dotPin(c, 'CLK', pins.CLK, pinY, values)}
          {dotPin(c, 'CEN', pins.CEN, pinY, values)}
          {dotPin(c, 'SR', pins.SR, pinY, values)}
        </>
      )}
    </g>
  )
}

function dotPin(c: SlotInfo['cell']['cell'], pin: string, x: number, y: number, values: Values) {
  const p = pinValue(c, pin, values)
  return <g key={pin}>{dot(x, y, p.value, p.connected, 2)}</g>
}

/** Cell-zoom overlay for an LC slot: pin names, LUT bit strip with the live row, DFF settings. */
export function LogicCellDetail({ s, values }: { s: SlotInfo; values: Values }) {
  const c = s.cell.cell
  const init = c.parameters.LUT_INIT ?? '0'.repeat(16)
  const { lut, dff, inputY, out, pins, pinY } = LC_PARTS
  const ins = LUT_INPUTS.map((p) => pinValue(c, p, values).value)
  const active = new Set(lutRows(ins))
  const dffOn = isOn(c, 'DFF_ENABLE')
  const carryOn = isOn(c, 'CARRY_ENABLE')
  const w = (lut.width - 4) / 16
  return (
    <g transform={`translate(${s.rect.x},${s.rect.y})`} className="ch-lc-detail">
      <text className="ch-mini" x={LC_SLOT.width - 3} y={7} textAnchor="end">
        {lutInitHex(init)}
      </text>
      {LUT_INPUTS.map((p, i) => (
        <text key={p} className="ch-mini" x={8.5} y={inputY[i] - 1.2}>
          {p}
        </text>
      ))}
      {/* 16 LUT bits, bit 15 left .. bit 0 right (LUT_INIT order); live row(s) outlined */}
      {Array.from({ length: 16 }, (_, j) => {
        const row = 15 - j
        const bit = init[j] === '1'
        return (
          <rect
            key={j}
            x={lut.x + 2 + j * w}
            y={lut.y + 17}
            width={w - 0.3}
            height={7}
            className={`ch-lutbit${bit ? ' ch-lutbit-1' : ''}${active.has(row) ? ' ch-lutbit-active' : ''}`}
          >
            <title>{`row ${row}: I3..I0 = ${row.toString(2).padStart(4, '0')} → ${bit ? 1 : 0}`}</title>
          </rect>
        )
      })}
      <text className="ch-mini" x={out.x - 1} y={out.y - 4} textAnchor="end">
        O
      </text>
      {dffOn && (
        <text className="ch-mini" x={dff.x + dff.width / 2} y={dff.y + 19} textAnchor="middle">
          {isOn(c, 'NEG_CLK') ? '↓clk' : '↑clk'}
          {c.connections.SR?.length ? (isOn(c, 'SET_NORESET') ? ' S' : ' R') : ''}
          {c.connections.SR?.length && isOn(c, 'ASYNC_SR') ? 'a' : ''}
        </text>
      )}
      {carryOn && (
        <>
          <text className="ch-mini" x={pins.CIN} y={pinY + 4.6} textAnchor="middle">
            CI
          </text>
          <text className="ch-mini" x={pins.COUT} y={pinY + 4.6} textAnchor="middle">
            CO
          </text>
        </>
      )}
      {dffOn &&
        (['CLK', 'CEN', 'SR'] as const).map((p) => (
          <text key={p} className="ch-mini" x={pins[p]} y={pinY + 4.6} textAnchor="middle">
            {p === 'CEN' ? 'CE' : p}
          </text>
        ))}
    </g>
  )
}

/** SB_IO slot: pad, port name, direction, value; inputs are clickable (toggle). */
export function IoSlot({ s, values, selected }: { s: SlotInfo; values: Values; selected: boolean }) {
  const c = s.cell.cell
  const pin = pinValue(c, 'PACKAGE_PIN', values)
  const isIn = s.io?.direction === 'input'
  const label = s.io?.label ?? s.cell.name
  return (
    <g
      transform={`translate(${s.rect.x},${s.rect.y})`}
      className={`ch-io${isIn ? ' ch-clickable' : ''}${selected ? ' ch-selected' : ''}`}
      data-slot={s.cell.name}
      data-port={isIn ? s.io!.port : undefined}
      data-bit={isIn ? s.io!.bit : undefined}
    >
      <title>{isIn ? `Click to toggle ${label}` : `${label} (${s.io?.direction ?? 'io'})`}</title>
      <rect className="ch-slot" width={s.rect.width} height={s.rect.height} rx={6} />
      <text className="ch-slot-name" x={5} y={12}>
        {s.cell.bel.slot}
      </text>
      <rect x={36} y={18} width={40} height={40} rx={6} fill={valueColor(pin.value)} className="ch-pad" />
      <text className="ch-pad-text" x={56} y={44} textAnchor="middle">
        {pin.value}
      </text>
      <text className="ch-io-name" x={56} y={86} textAnchor="middle">
        {label}
      </text>
      <text className="ch-io-dir" x={56} y={108} textAnchor="middle">
        {isIn ? 'INPUT  ▶' : s.io ? '◀  OUTPUT' : 'IO'}
      </text>
    </g>
  )
}

export function GbSlot({ s, values, selected }: { s: SlotInfo; values: Values; selected: boolean }) {
  const c = s.cell.cell
  const i = pinValue(c, 'USER_SIGNAL_TO_GLOBAL_BUFFER', values)
  const o = pinValue(c, 'GLOBAL_BUFFER_OUTPUT', values)
  return (
    <g
      transform={`translate(${s.rect.x},${s.rect.y})`}
      className={`ch-io${selected ? ' ch-selected' : ''}`}
      data-slot={s.cell.name}
    >
      <title>Global buffer: drives a global (clock) network</title>
      <rect className="ch-slot" width={s.rect.width} height={s.rect.height} rx={6} />
      <text className="ch-io-dir" x={10} y={32}>
        GLOBAL BUF
      </text>
      <circle cx={150} cy={27} r={7} fill={valueColor(i.value)} />
      <path className="ch-wire" d="M157,27H190" stroke={valueColor(o.value)} />
      <circle cx={200} cy={27} r={7} fill={valueColor(o.value)} />
    </g>
  )
}
