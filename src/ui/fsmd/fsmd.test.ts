import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import { currentStateIndex } from '../../shared/fsm.ts'
import type { FsmInfo, FsmSignal } from '../../shared/types.ts'
import { createSimulator } from '../../engine/sim/index.ts'
import { conditionLabel, inputLabels, mergeConditions, outputLabels, resetInputIndex } from './conditions.ts'
import { extractDatapath, layoutDatapath } from './datapath.ts'
import { formatWord, gateBitMap, wordValue } from './live.ts'
import { buildStateGraph, layoutStateGraph, takenTransition } from './stateGraph.ts'

const ex = (name: string) => EXAMPLES.find((e) => e.name === name)!
const amod = (name: string) => ex(name).analysis.netlist.modules[name]

describe('condition labels', () => {
  const labels = ['rst', 'start', 'a == b']
  it('formats terms, omits don’t-cares, negates', () => {
    expect(conditionLabel(['0', '1', '-'], labels)).toBe('!rst & start')
    expect(conditionLabel(['-', '-', '-'], labels)).toBe('always')
    expect(conditionLabel(['1', '-', '-'], labels)).toBe('rst')
    expect(conditionLabel(['0', '-', '0'], labels)).toBe('!rst & !(a == b)')
  })
  it('merges parallel conditions; always wins', () => {
    expect(mergeConditions(['rst', '!rst & !start', 'rst'])).toEqual(['rst', '!rst & !start'])
    expect(mergeConditions(['rst', 'always'])).toEqual(['always'])
  })
  it('names internal status signals by their driver expression', () => {
    const fsm = ex('gcd').analysis.fsms[0]
    expect(inputLabels(fsm, amod('gcd'))).toEqual(['rst', 'start', 'a == b'])
  })
  it('names internal control signals by what they drive', () => {
    const fsm = ex('gcd').analysis.fsms[0]
    const out = outputLabels(fsm, amod('gcd'))
    expect(out[0]).toBe('done')
    expect(out.some((l) => /^mux sel @ line \d+$/.test(l))).toBe(true)
  })
  it('finds the reset input', () => {
    const sig = (label: string): FsmSignal => ({ label, net: label, index: 0, kind: 'port' })
    const fsm = { inputs: [sig('start'), sig('rst')] } as FsmInfo
    expect(resetInputIndex(fsm)).toBe(1)
  })
})

describe.each(['traffic_light_fsm', 'vending_machine', 'gcd'])('state graph (%s)', (name) => {
  const fsm = ex(name).analysis.fsms[0]
  const g = buildStateGraph(fsm, amod(name))

  it('has one node per state, reset marked', () => {
    expect(g.nodes).toHaveLength(fsm.states.length)
    expect(g.nodes.filter((n) => n.reset).map((n) => n.label)).toEqual([fsm.states[fsm.resetState!].name])
    for (const n of g.nodes) expect(n.label).toBe(fsm.states[n.index].name)
  })

  it('has one arc per distinct from->to, covering every transition', () => {
    const pairs = new Set(fsm.transitions.map((t) => `${t.from}>${t.to}`))
    expect(g.arcs).toHaveLength(pairs.size)
    expect(new Set(g.arcs.map((a) => `${a.from}>${a.to}`))).toEqual(pairs)
    expect(g.arcs.flatMap((a) => a.transitions).sort((a, b) => a - b)).toEqual(
      fsm.transitions.map((_, i) => i),
    )
  })

  it('lays out every state and arc', async () => {
    const l = await layoutStateGraph(g)
    expect(l.states).toHaveLength(g.nodes.length)
    expect(l.arcs).toHaveLength(g.arcs.length)
    for (const a of l.arcs) expect(a.d).toMatch(/^M/)
  })
})

describe('state graphs match the sources', () => {
  const arcs = (name: string) => {
    const fsm = ex(name).analysis.fsms[0]
    const g = buildStateGraph(fsm, amod(name))
    const n = (i: number) => g.nodes[i].label
    return Object.fromEntries(g.arcs.map((a) => [`${n(a.from)}>${n(a.to)}`, a.lines]))
  }
  it('traffic light: GREEN -> YELLOW -> RED -> GREEN, rst back to GREEN', () => {
    expect(arcs('traffic_light_fsm')).toEqual({
      'GREEN>GREEN': ['rst'],
      'GREEN>YELLOW': ['!rst'],
      'YELLOW>RED': ['!rst'],
      'YELLOW>GREEN': ['rst'],
      'RED>GREEN': ['always'],
    })
  })
  it('gcd: IDLE -start-> CALC -a==b-> DONE -!start-> IDLE', () => {
    const a = arcs('gcd')
    expect(a['IDLE>CALC']).toEqual(['!rst & start'])
    expect(a['CALC>DONE']).toEqual(['!rst & a == b'])
    expect(a['CALC>CALC']).toEqual(['!rst & !(a == b)'])
    expect(a['DONE>IDLE']).toEqual(['!rst & !start', 'rst'])
  })
  it('vending machine: coins add up, S15/S20 return to S0', () => {
    const a = arcs('vending_machine')
    expect(a['S0>S5']).toEqual(['!rst & nickel & !dime'])
    expect(a['S0>S10']).toEqual(['!rst & dime'])
    expect(a['S10>S20']).toEqual(['!rst & dime'])
    expect(a['S15>S0']).toEqual(['always'])
    expect(a['S20>S0']).toEqual(['always'])
  })
})

describe('gcd datapath', () => {
  const dp = extractDatapath(ex('gcd').analysis)
  const kinds = (k: string) => dp.blocks.filter((b) => b.kind === k)

  it('extracts registers, subtractors, comparators, muxes and the controller', () => {
    expect(
      kinds('reg')
        .map((b) => b.label)
        .sort(),
    ).toEqual(['a', 'b'])
    expect(kinds('alu').map((b) => b.label)).toEqual(['−', '−'])
    expect(
      kinds('cmp')
        .map((b) => b.label)
        .sort(),
    ).toEqual(['==', '>'])
    expect(kinds('mux').length).toBeGreaterThanOrEqual(2)
    const ctl = kinds('controller')
    expect(ctl).toHaveLength(1)
    expect(ctl[0].pins.filter((p) => p.role === 'status').map((p) => p.label)).toEqual([
      'rst',
      'start',
      'a == b',
    ])
    expect(ctl[0].pins.some((p) => p.role === 'control')).toBe(true)
  })

  it('wires status into and control out of the controller, with bus widths', () => {
    const ctl = kinds('controller')[0].id
    const status = dp.edges.filter((e) => e.kind === 'status')
    expect(status.every((e) => e.to.block === ctl)).toBe(true)
    expect(status).toHaveLength(3)
    expect(dp.edges.some((e) => e.kind === 'control' && e.from.block === ctl)).toBe(true)
    const sub = kinds('alu')[0].id
    expect(dp.edges.filter((e) => e.to.block === sub).map((e) => e.bits.length)).toEqual([4, 4])
  })

  it('every edge endpoint is a pin of an existing block', async () => {
    const pins = new Set(dp.blocks.flatMap((b) => b.pins.map((p) => `${b.id}#${p.id}`)))
    for (const e of dp.edges) {
      expect(pins.has(`${e.from.block}#${e.from.pin}`), JSON.stringify(e.from)).toBe(true)
      expect(pins.has(`${e.to.block}#${e.to.pin}`), JSON.stringify(e.to)).toBe(true)
    }
    const l = await layoutDatapath(dp)
    expect(l.edges.every((e) => e.d.startsWith('M'))).toBe(true)
  })
})

describe.each(EXAMPLES.map((e) => e.name))('datapath (%s)', (name) => {
  it('builds and lays out', async () => {
    const e = ex(name)
    const dp = extractDatapath(e.analysis)
    expect(dp.blocks.filter((b) => b.kind === 'controller')).toHaveLength(e.analysis.fsms.length)
    const l = await layoutDatapath(dp)
    expect(l.blocks.length).toBe(dp.blocks.length)
  })
})

describe('live gcd run', () => {
  it('maps registers to gate values and finds the transitions taken', () => {
    const e = ex('gcd')
    const fsm = e.analysis.fsms[0]
    const g = buildStateGraph(fsm, amod('gcd'))
    const sim = createSimulator(e.fixture, 'gcd')
    const map = gateBitMap(amod('gcd'), e.fixture.modules.gcd)
    const regs = extractDatapath(e.analysis).blocks.filter((b) => b.kind === 'reg')
    const reg = (n: string) =>
      formatWord(wordValue(regs.find((r) => r.label === n)!.valueBits!, map, sim.getWireValues())!)
    const state = () => fsm.states[currentStateIndex(fsm, e.fixture, 'gcd', sim.getWireValues())!].name

    sim.setInput('a_in', 12)
    sim.setInput('b_in', 8)
    sim.setInput('start', 1)
    expect(state()).toBe('IDLE')
    let prev = sim.getWireValues()
    sim.step()
    expect(state()).toBe('CALC')
    expect([reg('a'), reg('b')]).toEqual(['12', '8'])
    const taken = takenTransition(
      fsm,
      g,
      0,
      currentStateIndex(fsm, e.fixture, 'gcd', sim.getWireValues()),
      e.fixture,
      'gcd',
      prev,
    )
    expect(taken && g.nodes[taken.arc.to].label).toBe('CALC')
    for (let i = 0; i < 10 && state() !== 'DONE'; i++) {
      prev = sim.getWireValues()
      sim.step()
    }
    expect(state()).toBe('DONE')
    expect([reg('a'), reg('b')]).toEqual(['4', '4'])
  })
})
