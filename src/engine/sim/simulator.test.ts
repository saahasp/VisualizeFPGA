import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import type { Bit, Logic, YosysCell, YosysNetlist } from '../../shared/types.ts'
import { createSimulator } from './index.ts'

const fixture = (name: string) => {
  const ex = EXAMPLES.find((e) => e.name === name)
  if (!ex) throw new Error(`no example ${name}`)
  return createSimulator(ex.fixture, name)
}

const toInt = (bits: Logic[]) => bits.reduce<number>((acc, b, i) => acc | ((b === 1 ? 1 : 0) << i), 0)

/** Build a tiny netlist by hand. Ports: name -> [direction, bits]. */
function netlist(
  ports: Record<string, ['input' | 'output', Bit[]]>,
  cells: [YosysCell['type'], Record<string, Bit>][],
  netnames: Record<string, { bits: Bit[]; init?: string }> = {},
): YosysNetlist {
  const dirs: Record<string, 'input' | 'output'> = { Y: 'output', Q: 'output' }
  return {
    creator: 'test',
    modules: {
      t: {
        attributes: {},
        ports: Object.fromEntries(
          Object.entries(ports).map(([n, [direction, bits]]) => [n, { direction, bits }]),
        ),
        cells: Object.fromEntries(
          cells.map(([type, conns], i) => [
            `c${i}`,
            {
              hide_name: 1,
              type,
              parameters: {},
              attributes: {},
              port_directions: Object.fromEntries(Object.keys(conns).map((p) => [p, dirs[p] ?? 'input'])),
              connections: Object.fromEntries(Object.entries(conns).map(([p, b]) => [p, [b]])),
            },
          ]),
        ),
        netnames: Object.fromEntries(
          Object.entries(netnames).map(([n, { bits, init }]) => [
            n,
            { hide_name: 0, bits, attributes: (init ? { init } : {}) as Record<string, string> },
          ]),
        ),
      },
    },
  }
}

describe('combinational fixtures (full truth tables)', () => {
  it('and_gate', () => {
    const sim = fixture('and_gate')
    for (let a = 0; a < 2; a++)
      for (let b = 0; b < 2; b++) {
        sim.setInput('a', a)
        sim.setInput('b', b)
        expect(sim.getOutputs(), `a=${a} b=${b}`).toEqual({ y: [a & b] })
      }
  })

  it('full_adder', () => {
    const sim = fixture('full_adder')
    for (let v = 0; v < 8; v++) {
      const [a, b, cin] = [v & 1, (v >> 1) & 1, (v >> 2) & 1]
      sim.setInput('a', a)
      sim.setInput('b', b)
      sim.setInput('cin', cin)
      const total = a + b + cin
      expect(sim.getOutputs(), `a=${a} b=${b} cin=${cin}`).toEqual({ sum: [total & 1], cout: [total >> 1] })
    }
  })

  it('mux2', () => {
    const sim = fixture('mux2')
    for (let v = 0; v < 8; v++) {
      const [a, b, sel] = [v & 1, (v >> 1) & 1, (v >> 2) & 1]
      sim.setInput('a', a)
      sim.setInput('b', b)
      sim.setInput('sel', [sel as Logic])
      expect(sim.getOutputs().y, `a=${a} b=${b} sel=${sel}`).toEqual([sel ? b : a])
    }
  })

  it('reports ports in order with no clocks, and wire values for every net', () => {
    const sim = fixture('full_adder')
    expect(sim.ports.map((p) => [p.name, p.direction, p.width, p.isClock])).toEqual([
      ['a', 'input', 1, false],
      ['b', 'input', 1, false],
      ['cin', 'input', 1, false],
      ['sum', 'output', 1, false],
      ['cout', 'output', 1, false],
    ])
    const mod = EXAMPLES.find((e) => e.name === 'full_adder')!.fixture.modules.full_adder
    const nets = new Set<number>()
    for (const c of Object.values(mod.cells))
      for (const bits of Object.values(c.connections))
        for (const b of bits) if (typeof b === 'number') nets.add(b)
    const values = sim.getWireValues()
    expect([...values.keys()].sort((x, y) => x - y)).toEqual([...nets].sort((x, y) => x - y))
    for (const v of values.values()) expect([0, 1]).toContain(v)
  })

  it('throws on unknown or non-input ports', () => {
    const sim = fixture('and_gate')
    expect(() => sim.setInput('nope', 1)).toThrow()
    expect(() => sim.setInput('y', 1)).toThrow()
  })
})

describe('counter4', () => {
  it('detects clk as the only clock', () => {
    const sim = fixture('counter4')
    expect(sim.ports.filter((p) => p.isClock).map((p) => p.name)).toEqual(['clk'])
    expect(sim.ports.find((p) => p.name === 'count')?.width).toBe(4)
  })

  it('powers up at 0, counts 0..15, wraps to 0', () => {
    const sim = fixture('counter4')
    expect(sim.getOutputs().count).toEqual([0, 0, 0, 0])
    for (let i = 1; i <= 16; i++) {
      sim.step()
      expect(toInt(sim.getOutputs().count), `after ${i} steps`).toBe(i % 16)
      expect(sim.cycle).toBe(i)
    }
  })

  it('rst clears it (synchronously), reset() returns to power-up', () => {
    const sim = fixture('counter4')
    for (let i = 0; i < 5; i++) sim.step()
    expect(toInt(sim.getOutputs().count)).toBe(5)
    sim.setInput('rst', 1)
    expect(toInt(sim.getOutputs().count)).toBe(5) // synchronous: no change until the clock
    sim.step()
    expect(toInt(sim.getOutputs().count)).toBe(0)
    sim.step()
    expect(toInt(sim.getOutputs().count)).toBe(0)
    sim.setInput('rst', 0)
    sim.step()
    sim.step()
    expect(toInt(sim.getOutputs().count)).toBe(2)
    sim.reset()
    expect(sim.cycle).toBe(0)
    expect(sim.getPortValues()).toEqual({ clk: [0], rst: [0], count: [0, 0, 0, 0] })
  })

  it('driving clk by hand clocks on the rising edge', () => {
    const sim = fixture('counter4')
    sim.setInput('clk', 1)
    expect(toInt(sim.getOutputs().count)).toBe(1)
    sim.setInput('clk', 1)
    expect(toInt(sim.getOutputs().count)).toBe(1)
    sim.setInput('clk', 0)
    expect(toInt(sim.getOutputs().count)).toBe(1)
    sim.setInput('clk', 1)
    expect(toInt(sim.getOutputs().count)).toBe(2)
  })
})

describe('traffic_light_fsm', () => {
  it('rst + step -> green, then cycles green -> yellow -> red -> green', () => {
    const sim = fixture('traffic_light_fsm')
    sim.setInput('rst', 1)
    sim.step()
    expect(sim.getOutputs()).toEqual({ red: [0], yellow: [0], green: [1] })
    sim.setInput('rst', 0)
    const expected = ['yellow', 'red', 'green', 'yellow', 'red', 'green']
    for (const color of expected) {
      sim.step()
      const out = sim.getOutputs()
      expect(out, `expected ${color}`).toEqual({
        red: [color === 'red' ? 1 : 0],
        yellow: [color === 'yellow' ? 1 : 0],
        green: [color === 'green' ? 1 : 0],
      })
    }
  })
})

describe('x-propagation', () => {
  const gate = (type: YosysCell['type'], conns: Record<string, Bit>) =>
    createSimulator(
      netlist({ a: ['input', [2]], b: ['input', [3]], s: ['input', [4]], y: ['output', [5]] }, [
        [type, { ...conns, Y: 5 }],
      ]),
      't',
    )

  it('0 & x = 0, 1 & x = x', () => {
    const sim = gate('$_AND_', { A: 2, B: 'x' })
    expect(sim.getOutputs().y).toEqual([0])
    sim.setInput('a', 1)
    expect(sim.getOutputs().y).toEqual(['x'])
  })

  it('1 | x = 1, 0 | x = x', () => {
    const sim = gate('$_OR_', { A: 2, B: 'z' })
    expect(sim.getOutputs().y).toEqual(['x'])
    sim.setInput('a', 1)
    expect(sim.getOutputs().y).toEqual([1])
  })

  it('x ^ anything = x, ~x = x', () => {
    expect(gate('$_XOR_', { A: 2, B: 'x' }).getOutputs().y).toEqual(['x'])
    expect(gate('$_NOT_', { A: 'x' }).getOutputs().y).toEqual(['x'])
    expect(gate('$_BUF_', { A: 'x' }).getOutputs().y).toEqual(['x'])
  })

  it('mux with S = x gives A if A == B, else x', () => {
    const sim = gate('$_MUX_', { A: 2, B: 3, S: 4 })
    sim.setInput('s', ['x'])
    expect(sim.getOutputs().y).toEqual([0])
    sim.setInput('b', 1)
    expect(sim.getOutputs().y).toEqual(['x'])
    sim.setInput('a', 1)
    expect(sim.getOutputs().y).toEqual([1])
    sim.setInput('a', ['x'])
    sim.setInput('b', ['x'])
    expect(sim.getOutputs().y).toEqual(['x'])
  })

  it('x inputs propagate through the fixtures', () => {
    const sim = fixture('and_gate')
    sim.setInput('a', ['x'])
    expect(sim.getOutputs().y).toEqual([0])
    sim.setInput('b', 1)
    expect(sim.getOutputs().y).toEqual(['x'])
  })

  it('undriven nets read x', () => {
    const sim = createSimulator(netlist({ y: ['output', [7]] }, []), 't')
    expect(sim.getOutputs().y).toEqual(['x'])
  })
})

describe('flip-flops', () => {
  // clk=2, d=3, r=4, q=5
  const ffNet = (
    type: YosysCell['type'],
    init?: string,
    extra: [YosysCell['type'], Record<string, Bit>][] = [],
  ) =>
    netlist(
      { clk: ['input', [2]], d: ['input', [3]], r: ['input', [4]], q: ['output', [5]] },
      [[type, type === '$_DFF_P_' ? { C: 2, D: 3, Q: 5 } : { C: 2, D: 3, R: 4, Q: 5 }], ...extra],
      { q: { bits: [5], init } },
    )

  it('power-up = init attribute, else 0', () => {
    expect(createSimulator(ffNet('$_DFF_P_'), 't').getOutputs().q).toEqual([0])
    expect(createSimulator(ffNet('$_DFF_P_', '1'), 't').getOutputs().q).toEqual([1])
    expect(createSimulator(ffNet('$_DFF_P_', 'x'), 't').getOutputs().q).toEqual([0])
  })

  it('multi-bit init is LSB last', () => {
    const net = netlist(
      { clk: ['input', [2]], q: ['output', [5, 6]] },
      [
        ['$_DFF_P_', { C: 2, D: 5, Q: 5 }],
        ['$_DFF_P_', { C: 2, D: 6, Q: 6 }],
      ],
      { q: { bits: [5, 6], init: '10' } },
    )
    const sim = createSimulator(net, 't')
    expect(sim.getOutputs().q).toEqual([0, 1])
    sim.step()
    expect(sim.getOutputs().q).toEqual([0, 1])
    sim.reset()
    expect(sim.getOutputs().q).toEqual([0, 1])
  })

  it('$_DFF_PP0_: async reset while R=1, then clocks normally', () => {
    const sim = createSimulator(ffNet('$_DFF_PP0_', '1'), 't')
    expect(sim.getOutputs().q).toEqual([1])
    sim.setInput('r', 1)
    expect(sim.getOutputs().q).toEqual([0]) // immediately, no clock
    sim.setInput('d', 1)
    sim.step()
    expect(sim.getOutputs().q).toEqual([0]) // held in reset
    sim.setInput('r', 0)
    expect(sim.getOutputs().q).toEqual([0])
    sim.step()
    expect(sim.getOutputs().q).toEqual([1])
  })

  it('$_DFF_PP1_: async set while R=1', () => {
    const sim = createSimulator(ffNet('$_DFF_PP1_'), 't')
    expect(sim.getOutputs().q).toEqual([0])
    sim.setInput('r', 1)
    expect(sim.getOutputs().q).toEqual([1])
    sim.setInput('r', 0)
    sim.step()
    expect(sim.getOutputs().q).toEqual([0]) // d = 0
  })

  it('negedge clock through $_NOT_ is detected and fires on the falling edge', () => {
    const net = netlist({ clk: ['input', [2]], d: ['input', [3]], q: ['output', [5]] }, [
      ['$_NOT_', { A: 2, Y: 6 }],
      ['$_BUF_', { A: 6, Y: 7 }],
      ['$_DFF_P_', { C: 7, D: 3, Q: 5 }],
    ])
    const sim = createSimulator(net, 't')
    expect(sim.ports.find((p) => p.name === 'clk')?.isClock).toBe(true)
    expect(sim.ports.find((p) => p.name === 'd')?.isClock).toBe(false)
    sim.setInput('d', 1)
    sim.setInput('clk', 1)
    expect(sim.getOutputs().q).toEqual([0])
    sim.setInput('clk', 0)
    expect(sim.getOutputs().q).toEqual([1])
    sim.setInput('d', 0)
    sim.step()
    expect(sim.getOutputs().q).toEqual([0])
  })

  it('all FFs update simultaneously (shift register)', () => {
    // in(3) -> ff0 -> 5 -> ff1 -> 6 -> ff2 -> 7
    const net = netlist({ clk: ['input', [2]], d: ['input', [3]], q: ['output', [5, 6, 7]] }, [
      ['$_DFF_P_', { C: 2, D: 3, Q: 5 }],
      ['$_DFF_P_', { C: 2, D: 5, Q: 6 }],
      ['$_DFF_P_', { C: 2, D: 6, Q: 7 }],
    ])
    const sim = createSimulator(net, 't')
    sim.setInput('d', 1)
    sim.step()
    expect(sim.getOutputs().q).toEqual([1, 0, 0])
    sim.setInput('d', 0)
    sim.step()
    expect(sim.getOutputs().q).toEqual([0, 1, 0])
    sim.step()
    expect(sim.getOutputs().q).toEqual([0, 0, 1])
  })

  it('x on the clock edge makes Q x only when D differs from Q', () => {
    const sim = createSimulator(ffNet('$_DFF_P_'), 't')
    sim.setInput('clk', ['x'])
    expect(sim.getOutputs().q).toEqual([0]) // D == Q == 0
    sim.setInput('clk', 0)
    sim.setInput('d', 1)
    sim.setInput('clk', ['x'])
    expect(sim.getOutputs().q).toEqual(['x'])
  })
})

describe('combinational loops', () => {
  it('a ring oscillator settles to x instead of hanging', () => {
    const net = netlist({ en: ['input', [2]], y: ['output', [3]] }, [
      ['$_AND_', { A: 2, B: 5, Y: 3 }],
      ['$_NOT_', { A: 3, Y: 4 }],
      ['$_NOT_', { A: 4, Y: 5 }],
      ['$_NOT_', { A: 5, Y: 6 }],
      ['$_BUF_', { A: 6, Y: 7 }],
    ])
    // Rewire: y = en & ~y (odd inversion loop).
    net.modules.t.cells.c0.connections.B = [4]
    const sim = createSimulator(net, 't')
    expect(sim.getOutputs().y).toEqual([0]) // en = 0 is controlling
    sim.setInput('en', 1)
    expect(sim.getOutputs().y).toEqual(['x'])
    sim.setInput('en', 0)
    expect(sim.getOutputs().y).toEqual([0])
  })

  it('a stable feedback loop (OR latch) keeps its value', () => {
    // y = set | y
    const net = netlist({ set: ['input', [2]], y: ['output', [3]] }, [['$_OR_', { A: 2, B: 3, Y: 3 }]])
    const sim = createSimulator(net, 't')
    expect(sim.getOutputs().y).toEqual(['x']) // unknown power-up
    sim.setInput('set', 1)
    expect(sim.getOutputs().y).toEqual([1])
    sim.setInput('set', 0)
    expect(sim.getOutputs().y).toEqual([1])
  })
})

describe('errors', () => {
  it('throws on cells outside ALLOWED_CELLS', () => {
    const net = netlist({ y: ['output', [3]] }, [])
    net.modules.t.cells.bad = {
      hide_name: 0,
      type: '$_DLATCH_P_' as YosysCell['type'],
      parameters: {},
      attributes: {},
      port_directions: {},
      connections: {},
    }
    expect(() => createSimulator(net, 't')).toThrow(/\$_DLATCH_P_/)
  })

  it('throws on a missing top module', () => {
    expect(() => createSimulator(netlist({}, []), 'nope')).toThrow(/nope/)
  })

  it('setInput validates array width', () => {
    expect(() => fixture('counter4').setInput('rst', [1, 0])).toThrow()
  })
})
