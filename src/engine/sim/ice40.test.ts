import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import type { Bit, Ice40CellType, Logic, PlacedDesign, Simulator, YosysCell } from '../../shared/types.ts'
import { evalTable } from './ice40.ts'
import { createIce40Simulator, createSimulator } from './index.ts'

/** Small seeded PRNG (mulberry32) so failures are reproducible. */
function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Drive both simulators with the same random actions and compare every output after every action.
 * Returns the action log (for failure messages).
 */
export function assertLockstep(a: Simulator, b: Simulator, seed: number, actions = 300): void {
  const portShape = (s: Simulator) => s.ports.map((p) => [p.name, p.direction, p.width, p.isClock])
  expect(portShape(b)).toEqual(portShape(a))
  const inputs = a.ports.filter((p) => p.direction === 'input' && !p.isClock)
  const rand = rng(seed)
  const log: string[] = ['power-up']
  const check = () => expect(b.getOutputs(), log.slice(-8).join(' -> ')).toEqual(a.getOutputs())
  check()
  for (let i = 0; i < actions; i++) {
    const r = rand()
    if (r < 0.02) {
      log.push('reset')
      a.reset()
      b.reset()
    } else if (r < 0.45 || inputs.length === 0) {
      log.push('step')
      a.step()
      b.step()
    } else {
      const port = inputs[Math.floor(rand() * inputs.length)]
      const value = Math.floor(rand() * 2 ** port.width)
      log.push(`${port.name}=${value}`)
      a.setInput(port.name, value)
      b.setInput(port.name, value)
    }
    check()
    expect(b.cycle).toBe(a.cycle)
  }
}

describe('equivalence: gate-level fixture vs placed iCE40 netlist', () => {
  EXAMPLES.forEach((ex, i) => {
    it(`${ex.name}: identical outputs after every one of 300 random actions`, () => {
      const gate = createSimulator(ex.fixture, ex.name)
      const ice = createIce40Simulator(ex.placed)
      expect(ice.top).toBe(ex.name)
      assertLockstep(gate, ice, 1000 + i)
    })
  })

  it('counter4 counts and resets on the placed netlist', () => {
    const sim = createIce40Simulator(EXAMPLES.find((e) => e.name === 'counter4')!.placed)
    const count = () => sim.getOutputs().count.reduce<number>((a, b, i) => a | ((b === 1 ? 1 : 0) << i), 0)
    expect(sim.ports.map((p) => p.name)).toEqual(['clk', 'rst', 'count'])
    for (let i = 1; i <= 17; i++) {
      sim.step()
      expect(count()).toBe(i % 16)
    }
    sim.setInput('rst', 1)
    sim.step()
    expect(count()).toBe(0)
  })

  it('getWireValues is keyed by placed-netlist BitIds and has no internal slots', () => {
    const ex = EXAMPLES.find((e) => e.name === 'full_adder')!
    const sim = createIce40Simulator(ex.placed)
    const ids = new Set(ex.placed.nets.map((n) => n.bit))
    const values = sim.getWireValues()
    for (const id of ids) expect(values.has(id), `net ${id}`).toBe(true)
    for (const id of values.keys()) expect(id).toBeGreaterThanOrEqual(2)
  })
})

describe('evalTable', () => {
  it('matches LUT_INIT bit order and is exact under x', () => {
    const and2 = parseInt('1111000000000000', 2) // I2 & I3 (and_gate fixture)
    expect(evalTable(and2, [0, 0, 1, 1])).toBe(1)
    expect(evalTable(and2, [0, 0, 1, 0])).toBe(0)
    expect(evalTable(and2, [0, 0, 0, 2])).toBe(0) // 0 & x = 0
    expect(evalTable(and2, [0, 0, 1, 2])).toBe(2) // 1 & x = x
    expect(evalTable(and2, [2, 2, 1, 1])).toBe(1) // don't-care inputs
    expect(evalTable(0b11101000, [1, 1, 2])).toBe(1) // majority with known pair
    expect(evalTable(0b11101000, [1, 0, 2])).toBe(2)
  })
})

/** Hand-built placed design: inputs/outputs are SB_IO-free (ports directly on nets) for focused tests. */
function placed(
  ports: Record<string, ['input' | 'output', Bit[]]>,
  cells: [Ice40CellType, Record<string, string>, Record<string, Bit[]>][],
): PlacedDesign {
  const lcDefaults = {
    LUT_INIT: '0000000000000000',
    NEG_CLK: '0',
    CARRY_ENABLE: '0',
    DFF_ENABLE: '0',
    SET_NORESET: '0',
    ASYNC_SR: '0',
    CIN_CONST: '0',
    CIN_SET: '0',
  }
  return {
    device: 'iCE40-HX1K',
    top: 't',
    netlist: {
      creator: 'test',
      modules: {
        top: {
          attributes: {},
          ports: Object.fromEntries(
            Object.entries(ports).map(([n, [direction, bits]]) => [n, { direction, bits }]),
          ),
          netnames: {},
          cells: Object.fromEntries(
            cells.map(([type, parameters, connections], i): [string, YosysCell<Ice40CellType>] => [
              `c${i}`,
              {
                hide_name: 1,
                type,
                parameters: type === 'ICESTORM_LC' ? { ...lcDefaults, ...parameters } : parameters,
                attributes: {},
                port_directions: {},
                connections,
              },
            ]),
          ),
        },
      },
    },
    cells: [],
    nets: [],
    utilization: { logicCells: 0, logicCellsTotal: 1280, io: 0 },
  }
}

// LUT_INIT that passes I0 through (O = I0): bits where index bit 0 is set.
const PASS_I0 = '1010101010101010'

describe('ICESTORM_LC flip-flop semantics (Yosys cells_sim.v)', () => {
  // clk=2 d=3 en=4 sr=5 q=6
  const ports = {
    clk: ['input', [2]],
    d: ['input', [3]],
    en: ['input', [4]],
    sr: ['input', [5]],
    q: ['output', [6]],
  } as Record<string, ['input' | 'output', Bit[]]>
  const ff = (params: Record<string, string>, conns: Record<string, Bit[]> = {}) =>
    createIce40Simulator(
      placed(ports, [
        [
          'ICESTORM_LC',
          { LUT_INIT: PASS_I0, DFF_ENABLE: '1', ...params },
          { I0: [3], CLK: [2], O: [6], ...conns },
        ],
      ]),
    )
  const q = (s: Simulator): Logic => s.getOutputs().q[0]

  it('powers up 0 and samples the LUT output on the rising edge', () => {
    const s = ff({})
    expect(s.ports.find((p) => p.name === 'clk')?.isClock).toBe(true)
    expect(q(s)).toBe(0)
    s.setInput('d', 1)
    expect(q(s)).toBe(0)
    s.step()
    expect(q(s)).toBe(1)
  })

  it('NEG_CLK=1 samples on the falling edge', () => {
    const s = ff({ NEG_CLK: '1' })
    s.setInput('d', 1)
    s.setInput('clk', 1)
    expect(q(s)).toBe(0)
    s.setInput('clk', 0)
    expect(q(s)).toBe(1)
  })

  it('CEN=0 holds Q, and also blocks the synchronous SR', () => {
    const s = ff({ SET_NORESET: '0' }, { CEN: [4], SR: [5] })
    s.setInput('en', 1)
    s.setInput('d', 1)
    s.step()
    expect(q(s)).toBe(1)
    s.setInput('en', 0)
    s.setInput('d', 0)
    s.step()
    expect(q(s)).toBe(1)
    s.setInput('sr', 1)
    s.step()
    expect(q(s)).toBe(1) // sync reset is gated by CEN
    s.setInput('en', 1)
    s.step()
    expect(q(s)).toBe(0)
  })

  it('ASYNC_SR=1 forces SET_NORESET immediately, regardless of CEN', () => {
    const s = ff({ ASYNC_SR: '1', SET_NORESET: '1' }, { CEN: [4], SR: [5] })
    expect(q(s)).toBe(0)
    s.setInput('sr', 1)
    expect(q(s)).toBe(1)
    s.setInput('sr', 0)
    s.setInput('en', 1)
    s.step()
    expect(q(s)).toBe(0)
  })

  it('x propagates through LUT inputs and an x clock edge', () => {
    const s = ff({})
    s.setInput('d', ['x'])
    s.step()
    expect(q(s)).toBe('x')
    s.setInput('d', 0)
    s.step()
    expect(q(s)).toBe(0)
  })
})

describe('ICESTORM_LC combinational outputs and carry', () => {
  it('O = LUT output when DFF_ENABLE=0, LO always; COUT = majority(I1, I2, CI)', () => {
    // a=2 b=3 ci=4 -> O=5 (XOR3 of I0..I2), LO=6, COUT=7
    const xor3 = '1001011010010110' // odd parity of I0, I1, I2 (I3 unused)
    const s = createIce40Simulator(
      placed(
        {
          a: ['input', [2]],
          b: ['input', [3]],
          ci: ['input', [4]],
          o: ['output', [5]],
          lo: ['output', [6]],
          co: ['output', [7]],
        },
        [
          [
            'ICESTORM_LC',
            { LUT_INIT: xor3, CARRY_ENABLE: '1' },
            { I0: [4], I1: [2], I2: [3], CIN: [4], O: [5], LO: [6], COUT: [7] },
          ],
        ],
      ),
    )
    for (let v = 0; v < 8; v++) {
      const [a, b, c] = [v & 1, (v >> 1) & 1, (v >> 2) & 1]
      s.setInput('a', a)
      s.setInput('b', b)
      s.setInput('ci', c)
      const out = s.getOutputs()
      expect(out.o, `v=${v}`).toEqual([a ^ b ^ c])
      expect(out.lo).toEqual(out.o)
      expect(out.co).toEqual([(a & b) | ((a | b) & c)])
    }
  })

  it('CIN_CONST=1 uses CIN_SET as the carry in', () => {
    const s = createIce40Simulator(
      placed({ a: ['input', [2]], co: ['output', [7]] }, [
        ['ICESTORM_LC', { CARRY_ENABLE: '1', CIN_CONST: '1', CIN_SET: '1' }, { I1: [2], COUT: [7] }],
      ]),
    )
    expect(s.getOutputs().co).toEqual([0])
    s.setInput('a', 1)
    expect(s.getOutputs().co).toEqual([1])
  })
})

describe('SB_IO / SB_GB', () => {
  it('simple input/output pads, global buffer clock detection, tristate output', () => {
    // pad_in=2 -> D_IN_0=3 -> GB -> 4 = CLK; LC passes I0 (d pad 5 -> 6) to O=7 -> output pad 8
    // tristate: D_OUT_0=6, OE from pad 9 -> pad 10
    const io = (
      pinType: string,
      conns: Record<string, Bit[]>,
    ): [Ice40CellType, Record<string, string>, Record<string, Bit[]>] => [
      'SB_IO',
      { PIN_TYPE: pinType },
      conns,
    ]
    const s = createIce40Simulator(
      placed(
        {
          clk: ['input', [2]],
          d: ['input', [5]],
          oe: ['input', [9]],
          q: ['output', [8]],
          t: ['output', [10]],
        },
        [
          io('000001', { PACKAGE_PIN: [2], D_IN_0: [3] }),
          ['SB_GB', {}, { USER_SIGNAL_TO_GLOBAL_BUFFER: [3], GLOBAL_BUFFER_OUTPUT: [4] }],
          io('000001', { PACKAGE_PIN: [5], D_IN_0: [6] }),
          io('000001', { PACKAGE_PIN: [9], D_IN_0: [11] }),
          ['ICESTORM_LC', { LUT_INIT: PASS_I0, DFF_ENABLE: '1' }, { I0: [6], CLK: [4], O: [7] }],
          io('011001', { PACKAGE_PIN: [8], D_OUT_0: [7] }),
          io('101001', { PACKAGE_PIN: [10], D_OUT_0: [6], OUTPUT_ENABLE: [11] }),
        ],
      ),
    )
    expect(s.ports.filter((p) => p.isClock).map((p) => p.name)).toEqual(['clk'])
    s.setInput('d', 1)
    expect(s.getOutputs()).toEqual({ q: [0], t: ['x'] })
    s.step()
    s.setInput('oe', 1)
    expect(s.getOutputs()).toEqual({ q: [1], t: [1] })
  })

  it('rejects unsupported cells and pin modes', () => {
    const bad = placed({}, [['SB_IO', { PIN_TYPE: '000000' }, { PACKAGE_PIN: [2], D_IN_0: [3] }]])
    expect(() => createIce40Simulator(bad)).toThrow(/simple inputs/)
    const unknown = placed({}, [])
    unknown.netlist.modules.top.cells.x = {
      ...unknown.netlist.modules.top.cells.x,
      type: 'SB_RAM40_4K' as Ice40CellType,
    } as YosysCell<Ice40CellType>
    unknown.netlist.modules.top.cells.x.connections = {}
    expect(() => createIce40Simulator(unknown)).toThrow(/SB_RAM40_4K/)
  })
})
