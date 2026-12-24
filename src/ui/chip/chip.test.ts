import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import { lutBit } from '../../shared/ice40.ts'
import type { Logic, YosysModule } from '../../shared/types.ts'
import { evalCombinational } from './explode.ts'
import { buildChipModel, GRID, PACKAGE, routeHops, slotRect, tileRect } from './geometry.ts'
import { lutOutput, lutRows, pinValue, truthTable } from './lc.ts'
import { fadeIn, layerOpacity, LEVEL_START, zoomLevel } from './zoom.ts'

const inside = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
  a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height

describe.each(EXAMPLES.map((e) => [e.name, e.placed] as const))('chip geometry (%s)', (_, design) => {
  const model = buildChipModel(design)

  it('maps every placed cell to a slot of the right tile kind, inside its tile', () => {
    expect(model.slots).toHaveLength(design.cells.length)
    for (const s of model.slots) {
      const want = s.cell.type === 'ICESTORM_LC' ? 'logic' : 'io'
      expect(s.tileKind, `${s.cell.name} @ ${s.cell.bel.x},${s.cell.bel.y}/${s.cell.bel.slot}`).toBe(want)
      expect(inside(s.rect, tileRect(s.cell.bel.x, s.cell.bel.y)), s.cell.name).toBe(true)
    }
  })

  it('no two cells share a slot', () => {
    const keys = model.slots.map((s) => `${s.cell.bel.x}/${s.cell.bel.y}/${s.cell.bel.slot}`)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('binds every top-level port bit to an SB_IO slot', () => {
    const bound = new Set(model.slots.filter((s) => s.io).map((s) => `${s.io!.port}[${s.io!.bit}]`))
    for (const [name, p] of Object.entries(design.netlist.modules.top.ports))
      p.bits.forEach((_b, i) => expect(bound.has(`${name}[${i}]`), `${name}[${i}]`).toBe(true))
  })

  it('every routed net produces a path through its tiles', () => {
    const routed = design.nets.filter((n) => n.routing.length > 0)
    expect(routed.length).toBeGreaterThan(0)
    expect(model.routes).toHaveLength(routed.length)
    for (const r of model.routes) {
      expect(r.d, r.net).toMatch(/^M-?[\d.]+,-?[\d.]+[La]/)
      expect(r.tiles.length).toBeGreaterThan(0)
      const net = routed.find((n) => n.name === r.net)!
      for (const seg of net.routing) expect(r.tiles).toContain(`${seg.x},${seg.y}`)
    }
  })

  it('used tiles hold exactly the placed cells', () => {
    expect(model.used.reduce((n, t) => n + t.cells.length, 0)).toBe(design.cells.length)
  })
})

describe('tile grid geometry', () => {
  it('fits the grid inside the package, y up', () => {
    expect(inside(GRID, PACKAGE)).toBe(true)
    expect(tileRect(0, 0).y).toBeGreaterThan(tileRect(0, 17).y) // y = 0 is the bottom row
    expect(slotRect(1, 1, 'lc7').y).toBeGreaterThan(slotRect(1, 1, 'lc4').y)
  })

  it('derives tile hops from pips, deduped, dropping same-tile hops', () => {
    const net = {
      name: 'n',
      hide_name: 0 as const,
      bit: 9,
      routing: [
        { x: 1, y: 14, wire: 'lutff_1:out', pip: '' },
        { x: 1, y: 17, wire: 'span12_vert_13', pip: '1.14.lutff_1:out.->.1.17.span12_vert_13' },
        { x: 1, y: 17, wire: 'local_g0_5', pip: '1.17.span12_vert_13.->.1.17.local_g0_5' },
        { x: 1, y: 17, wire: 'x', pip: '1.14.lutff_1:out.->.1.17.x' },
      ],
    }
    expect(routeHops(net)).toEqual({ tiles: ['1,14', '1,17'], hops: [['1,14', '1,17']] })
  })
})

describe('zoom levels', () => {
  it('selects the level from k', () => {
    expect(zoomLevel(0.01)).toBe('board')
    expect(zoomLevel(LEVEL_START.chip)).toBe('chip')
    expect(zoomLevel(0.5)).toBe('chip')
    expect(zoomLevel(LEVEL_START.tile)).toBe('tile')
    expect(zoomLevel(3)).toBe('tile')
    expect(zoomLevel(LEVEL_START.cell)).toBe('cell')
    expect(zoomLevel(50)).toBe('cell')
  })

  it('fades smoothly and monotonically', () => {
    expect(fadeIn(LEVEL_START.tile, LEVEL_START.tile)).toBeCloseTo(0.5)
    expect(fadeIn(LEVEL_START.tile / 2, LEVEL_START.tile)).toBe(0)
    expect(fadeIn(LEVEL_START.tile * 2, LEVEL_START.tile)).toBe(1)
    let prev = -1
    for (let k = 0.001; k < 100; k *= 1.1) {
      const o = layerOpacity(k)
      expect(o.tileDetail).toBeGreaterThanOrEqual(prev)
      prev = o.tileDetail
      for (const v of Object.values(o)) expect(v >= 0 && v <= 1).toBe(true)
    }
    expect(layerOpacity(0.01).lid).toBe(1)
    expect(layerOpacity(10).lid).toBe(0)
  })
})

describe('LUT truth table', () => {
  const init = '0110100110010110' // counter4: 4-input XOR (parity)

  it('matches lutBit on all 16 rows', () => {
    const tt = truthTable(init)
    expect(tt).toHaveLength(16)
    for (const r of tt) expect(r.out).toBe(lutBit(init, ...r.inputs))
    expect(tt[0b0101].inputs).toEqual([1, 0, 1, 0])
  })

  it('selects the row of the current inputs', () => {
    expect(lutRows([0, 0, 0, 0])).toEqual([0])
    expect(lutRows([1, 0, 0, 0])).toEqual([1])
    expect(lutRows([0, 1, 1, 0])).toEqual([6])
    expect(lutRows([1, 1, 1, 1])).toEqual([15])
    expect(lutRows([1, 'x', 0, 0])).toEqual([1, 3])
    expect(lutRows(['x', 'x', 0, 1])).toEqual([8, 9, 10, 11])
  })

  it('computes the output, x only when the consistent rows disagree', () => {
    expect(lutOutput(init, [1, 0, 0, 0])).toBe(1)
    expect(lutOutput(init, [1, 'x', 0, 0])).toBe('x')
    expect(lutOutput('1111000000000000', ['x', 'x', 1, 1])).toBe(1) // AND of I2, I3
  })

  it('reads unconnected pins with iCE40 defaults', () => {
    const lc = EXAMPLES.find((e) => e.name === 'counter4')!.placed.cells.find(
      (c) => c.name === 'count_SB_DFFSR_Q_3_D_SB_LUT4_O_LC',
    )!.cell
    const i3 = lc.connections.I3[0] as number // net ids change when fixtures are regenerated
    const values = new Map<number, Logic>([[i3, 1]])
    expect(pinValue(lc, 'I3', values)).toEqual({ value: 1, connected: true, net: i3 })
    expect(pinValue(lc, 'I0', values)).toEqual({ value: 0, connected: false })
    expect(pinValue(lc, 'CEN', values)).toEqual({ value: 1, connected: false })
    expect(pinValue(lc, 'CLK', values).value).toBe('x') // connected, no value yet
  })
})

describe('exploded LUT evaluation', () => {
  it('settles a small gate netlist', () => {
    // O = (I0 & I1) ^ ~I2
    const mod: YosysModule = {
      attributes: {},
      ports: {
        I0: { direction: 'input', bits: [2] },
        I1: { direction: 'input', bits: [3] },
        I2: { direction: 'input', bits: [4] },
        O: { direction: 'output', bits: [7] },
      },
      cells: {
        a: gate('$_AND_', { A: 2, B: 3, Y: 5 }),
        n: gate('$_NOT_', { A: 4, Y: 6 }),
        x: gate('$_XOR_', { A: 5, B: 6, Y: 7 }),
      },
      netnames: {},
    }
    for (let i = 0; i < 8; i++) {
      const [a, b, c] = [i & 1, (i >> 1) & 1, (i >> 2) & 1] as (0 | 1)[]
      const v = evalCombinational(mod, { I0: a, I1: b, I2: c })
      expect(v.get(7)).toBe((a & b) ^ (c ? 0 : 1))
    }
    expect(evalCombinational(mod, { I0: 0, I1: 'x', I2: 1 }).get(7)).toBe(0)
  })
})

function gate(type: YosysModule['cells'][string]['type'], conn: Record<string, number>) {
  return {
    hide_name: 1 as const,
    type,
    parameters: {},
    attributes: {},
    port_directions: Object.fromEntries(
      Object.keys(conn).map((p) => [p, p === 'Y' ? 'output' : 'input']),
    ) as Record<string, 'input' | 'output'>,
    connections: Object.fromEntries(Object.entries(conn).map(([p, b]) => [p, [b]])),
  }
}

describe('unsimulated cells (block RAM)', () => {
  it('marks both RAM tiles of an unsimulated ICESTORM_RAM; logic tiles are unaffected', () => {
    const base = EXAMPLES[0].placed
    const ram = { name: 'm_RAM', type: 'ICESTORM_RAM', bel: { x: 3, y: 1, slot: 'ram' } }
    const model = buildChipModel({
      ...base,
      unsimulated: {
        error: { message: 'Simulation unavailable', kind: 'unsupported-primitive' },
        cells: [ram],
      },
    })
    const marked = model.tiles.filter((t) => t.unsimulated.length).map((t) => `${t.x},${t.y}`)
    expect(marked).toEqual(['3,1', '3,2'])
    expect(model.slots).toHaveLength(base.cells.length)
    expect(buildChipModel(base).tiles.every((t) => t.unsimulated.length === 0)).toBe(true)
  })
})
