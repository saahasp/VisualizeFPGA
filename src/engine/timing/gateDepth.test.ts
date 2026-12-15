import { beforeAll, describe, expect, it } from 'vitest'
import cpu8Source from '../../../tests/stress/cpu8.sv?raw'
import mult24Source from '../../../tests/stress/mult24.sv?raw'
import { EXAMPLES } from '../../shared/examples.ts'
import { srcLines } from '../../shared/hierarchy.ts'
import type { GatePath, PathKind, YosysModule, YosysNetlist } from '../../shared/types.ts'
import { synthCore } from '../synth/synthCore.ts'
import { analyzeGateDepth } from './index.ts'

const isReg = (type: string) => type.startsWith('$_DFF_')

/** Exhaustive DFS over every path (exponential; small designs only). Max gate count per kind. */
function bruteForce(mod: YosysModule): Partial<Record<PathKind, number>> {
  const readers = new Map<number, { name: string; out: number }[]>()
  const ends = new Map<number, ('out' | 'reg')[]>()
  const addEnd = (b: unknown, e: 'out' | 'reg') => {
    if (typeof b === 'number') ends.set(b, [...(ends.get(b) ?? []), e])
  }
  for (const [name, c] of Object.entries(mod.cells)) {
    if (isReg(c.type)) {
      for (const [pin, bits] of Object.entries(c.connections))
        if (pin !== 'C' && pin !== 'Q') addEnd(bits[0], 'reg')
      continue
    }
    const out = c.connections.Y[0] as number
    for (const [pin, bits] of Object.entries(c.connections)) {
      if (pin === 'Y' || typeof bits[0] !== 'number') continue
      readers.set(bits[0], [...(readers.get(bits[0]) ?? []), { name, out }])
    }
  }
  for (const p of Object.values(mod.ports))
    if (p.direction === 'output') p.bits.forEach((b) => addEnd(b, 'out'))
  const result: Partial<Record<PathKind, number>> = {}
  const walk = (n: number, d: number, from: 'in' | 'reg') => {
    if (d > 0) {
      for (const e of ends.get(n) ?? []) {
        const k = `${from}-to-${e}` as PathKind
        result[k] = Math.max(result[k] ?? 0, d)
      }
    }
    for (const r of readers.get(n) ?? []) walk(r.out, d + 1, from)
  }
  for (const p of Object.values(mod.ports)) {
    if (p.direction === 'input') for (const b of p.bits) if (typeof b === 'number') walk(b, 0, 'in')
  }
  for (const c of Object.values(mod.cells)) if (isReg(c.type)) walk(c.connections.Q[0] as number, 0, 'reg')
  return result
}

function checkPath(mod: YosysModule, path: GatePath): void {
  expect(path.cells.length).toBeGreaterThanOrEqual(1)
  expect(path.bits).toHaveLength(path.cells.length + 1)
  path.cells.forEach((name, i) => {
    const cell = mod.cells[name]
    expect(cell, name).toBeDefined()
    expect(isReg(cell.type)).toBe(false)
    const inputs = Object.entries(cell.connections)
      .filter(([pin]) => cell.port_directions[pin] === 'input')
      .map(([, b]) => b[0])
    expect(inputs).toContain(path.bits[i])
    expect(cell.connections.Y[0]).toBe(path.bits[i + 1])
  })
  const fromReg = path.kind.startsWith('reg-')
  const toReg = path.kind.endsWith('-reg')
  if ('cell' in path.from) {
    expect(fromReg).toBe(true)
    const reg = mod.cells[path.from.cell]
    expect(isReg(reg.type)).toBe(true)
    expect(reg.connections.Q[0]).toBe(path.bits[0])
  } else {
    expect(fromReg).toBe(false)
    const port = mod.ports[path.from.port]
    expect(port.direction).toBe('input')
    expect(port.bits[path.from.bit]).toBe(path.bits[0])
  }
  const last = path.bits[path.bits.length - 1]
  if ('cell' in path.to) {
    expect(toReg).toBe(true)
    const reg = mod.cells[path.to.cell]
    expect(isReg(reg.type)).toBe(true)
    const ins = Object.entries(reg.connections).filter(([p]) => p !== 'C' && p !== 'Q')
    expect(ins.map(([, b]) => b[0])).toContain(last)
  } else {
    expect(toReg).toBe(false)
    const port = mod.ports[path.to.port]
    expect(port.direction).toBe('output')
    expect(port.bits[path.to.bit]).toBe(last)
  }
  const lines = [...new Set(path.cells.flatMap((c) => srcLines(mod.cells[c].attributes.src)))].sort(
    (a, b) => a - b,
  )
  expect(path.lines).toEqual(lines)
}

const depthOf = (ex: string) =>
  analyzeGateDepth(EXAMPLES.find((e) => e.name === ex)!.fixture, ex).paths[0].cells.length

describe('analyzeGateDepth', () => {
  for (const ex of EXAMPLES) {
    describe(ex.name, () => {
      const mod = ex.fixture.modules[ex.name]
      const report = analyzeGateDepth(ex.fixture, ex.name)

      it('paths are connected, start and end at ports or registers, one per kind, deepest first', () => {
        expect(report.paths.length).toBeGreaterThan(0)
        expect(new Set(report.paths.map((p) => p.kind)).size).toBe(report.paths.length)
        for (const p of report.paths) checkPath(mod, p)
        const depths = report.paths.map((p) => p.cells.length)
        expect(depths).toEqual([...depths].sort((a, b) => b - a))
      })

      it('is deterministic', () => {
        expect(analyzeGateDepth(structuredClone(ex.fixture), ex.name)).toEqual(report)
      })

      if (Object.values(mod.cells).some((c) => isReg(c.type))) {
        it('has a reg-to-reg path', () => {
          expect(report.paths.some((p) => p.kind === 'reg-to-reg')).toBe(true)
        })
      }

      if (Object.keys(mod.cells).length <= 60) {
        it('depth per kind matches a brute-force longest path', () => {
          const got = Object.fromEntries(report.paths.map((p) => [p.kind, p.cells.length]))
          expect(got).toEqual(bruteForce(mod))
        })
      }
    })
  }

  it('ripple_adder4 is deeper than full_adder', () => {
    expect(depthOf('ripple_adder4')).toBeGreaterThan(depthOf('full_adder'))
  })

  it('unknown top or empty module -> no paths', () => {
    expect(analyzeGateDepth(EXAMPLES[0].fixture, 'nope')).toEqual({ paths: [] })
    const empty: YosysNetlist = {
      creator: 't',
      modules: { m: { attributes: {}, ports: {}, cells: {}, netnames: {} } },
    }
    expect(analyzeGateDepth(empty, 'm')).toEqual({ paths: [] })
  })

  it('ignores constants and combinational loops without throwing', () => {
    const gate = (a: number | '0', b: number, y: number) => ({
      hide_name: 1 as const,
      type: '$_AND_' as const,
      parameters: {},
      attributes: {},
      port_directions: { A: 'input' as const, B: 'input' as const, Y: 'output' as const },
      connections: { A: [a], B: [b], Y: [y] },
    })
    const netlist: YosysNetlist = {
      creator: 't',
      modules: {
        m: {
          attributes: {},
          ports: { a: { direction: 'input', bits: [2] }, y: { direction: 'output', bits: [3, 5] } },
          // g1: a & 0 -> 3 (depth 1); g2/g3 form a loop 4 <-> 5.
          cells: { g1: gate('0', 2, 3), g2: gate(2, 5, 4), g3: gate(2, 4, 5) },
          netnames: {},
        },
      },
    }
    const r = analyzeGateDepth(netlist, 'm')
    expect(r.paths).toHaveLength(1)
    expect(r.paths[0]).toMatchObject({
      kind: 'in-to-out',
      cells: ['g1'],
      bits: [2, 3],
      to: { port: 'y', bit: 0 },
    })
  })

  describe('stress designs', () => {
    const netlists = new Map<string, YosysNetlist>()
    beforeAll(async () => {
      for (const [name, source] of Object.entries({ cpu8: cpu8Source, mult24: mult24Source })) {
        const r = await synthCore(source, name)
        if (!r.ok) throw new Error(JSON.stringify(r.errors))
        netlists.set(name, r.netlist)
      }
    }, 120_000)

    for (const name of ['cpu8', 'mult24']) {
      it(`${name}: under 50 ms, valid paths`, () => {
        const netlist = netlists.get(name)!
        const t0 = performance.now()
        const r = analyzeGateDepth(netlist, name)
        const ms = performance.now() - t0
        expect(ms).toBeLessThan(50)
        expect(r.paths.length).toBeGreaterThan(0)
        for (const p of r.paths) checkPath(netlist.modules[name], p)
      })
    }
  })
})
