import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import { analysisCore } from './analysisCore.ts'

describe('analysisCore (Yosys in Node)', () => {
  for (const ex of EXAMPLES) {
    it(`${ex.name}: finds the same FSMs as the fixture`, async () => {
      const r = await analysisCore(ex.source)
      if (!r.ok) throw new Error(JSON.stringify(r.errors))
      expect(r.analysis.top).toBe(ex.name)
      expect(r.analysis.fsms.length).toBe(ex.analysis.fsms.length)
      expect(r.analysis.fsms.length).toBe(
        ['traffic_light_fsm', 'vending_machine', 'gcd'].includes(ex.name) ? 1 : 0,
      )
      r.analysis.fsms.forEach((fsm, i) => {
        const want = ex.analysis.fsms[i]
        expect(fsm.name).toBe('state')
        expect(fsm.states).toEqual(want.states)
        expect(fsm.resetState).toBe(want.resetState)
        expect(fsm.transitions).toEqual(want.transitions)
        expect(fsm.inputs.map((s) => s.label)).toEqual(want.inputs.map((s) => s.label))
        expect(fsm.outputs.map((s) => s.label)).toEqual(want.outputs.map((s) => s.label))
      })
      // Everything else is word-level datapath.
      const types = Object.values(r.analysis.netlist.modules[ex.name].cells).map((c) => c.type)
      expect(types.filter((t) => t === '$fsm').length).toBe(r.analysis.fsms.length)
    })
  }

  it('gcd: enum state names, and the comparator as a controller input', async () => {
    const r = await analysisCore(EXAMPLES.find((e) => e.name === 'gcd')!.source, 'gcd')
    if (!r.ok) throw new Error(JSON.stringify(r.errors))
    const [fsm] = r.analysis.fsms
    expect(fsm.states.map((s) => s.name).sort()).toEqual(['CALC', 'DONE', 'IDLE'])
    expect(fsm.states[fsm.resetState!].name).toBe('IDLE')
    expect(fsm.inputs.map((s) => s.label)).toEqual(['rst', 'start', '$eq @ line 29'])
  })

  it('syntax error -> ok:false with the right line', async () => {
    const r = await analysisCore('module bad(input logic a, output logic y);\n  assign y = a\nendmodule\n')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors[0]).toMatchObject({ line: 3, message: expect.stringMatching(/syntax error/) })
    expect(r.errors[0].message).not.toContain('\u001b')
  })

  it('unknown top -> ok:false', async () => {
    const r = await analysisCore(EXAMPLES[0].source, 'nope')
    expect(r.ok).toBe(false)
  })
})
