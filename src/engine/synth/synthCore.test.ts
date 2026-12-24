import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import type { Logic, YosysNetlist } from '../../shared/types.ts'
import { createSimulator } from '../sim/index.ts'
import { parseErrors, stripAnsi, synthCore } from './synthCore.ts'

const cellCounts = (netlist: YosysNetlist, top: string) => {
  const counts: Record<string, number> = {}
  for (const c of Object.values(netlist.modules[top].cells)) counts[c.type] = (counts[c.type] ?? 0) + 1
  return counts
}

describe('error parsing', () => {
  it('strips ANSI and extracts design.sv line numbers', () => {
    const raw =
      '\u001b[96mdesign.sv:3: \u001b[0m\u001b[91mERROR: \u001b[0m\u001b[1m\u001b[34msyntax error, unexpected TOK_ENDMODULE\n\u001b[0m'
    expect(stripAnsi(raw)).toBe('design.sv:3: ERROR: syntax error, unexpected TOK_ENDMODULE\n')
    expect(parseErrors(stripAnsi(raw))).toEqual([
      { message: 'syntax error, unexpected TOK_ENDMODULE', line: 3 },
    ])
    expect(parseErrors("ERROR: Module `zzz' not found!")).toEqual([{ message: "Module `zzz' not found!" }])
    expect(parseErrors('design.sv:7.3-7.9: ERROR: bad')).toEqual([{ message: 'bad', line: 7 }])
  })
})

describe('synthCore (Yosys in Node)', () => {
  for (const ex of EXAMPLES) {
    it(`${ex.name}: synthesizes ok with the same cell counts as its fixture`, async () => {
      const r = await synthCore(ex.source, ex.name)
      if (!r.ok) throw new Error(JSON.stringify(r.errors))
      expect(r.top).toBe(ex.name)
      expect(r.log).toContain('Executing FLATTEN pass')
      expect(r.log).not.toContain('\u001b[')
      expect(cellCounts(r.netlist, r.top)).toEqual(cellCounts(ex.fixture, ex.name))
    })
  }

  it('finds the top module automatically', async () => {
    const r = await synthCore(EXAMPLES[0].source)
    expect(r.ok && r.top).toBe('and_gate')
  })

  it('flattens a hierarchy and picks the uninstantiated module as top', async () => {
    const src = [
      'module inv(input logic a, output logic y); assign y = ~a; endmodule',
      'module wrap(input logic a, output logic y); inv u(.a(a), .y(y)); endmodule',
    ].join('\n')
    const r = await synthCore(src)
    if (!r.ok) throw new Error(JSON.stringify(r.errors))
    expect(r.top).toBe('wrap')
    expect(cellCounts(r.netlist, 'wrap')).toEqual({ $_NOT_: 1 }) // $scopeinfo stripped
  })

  it('syntax error -> ok:false with the right line', async () => {
    const src = 'module bad(input logic a, output logic y);\n  assign y = a\nendmodule\n'
    const r = await synthCore(src)
    expect(r.ok).toBe(false)
    if (r.ok) return
    // slang (default frontend) points at the end of the statement missing its ';'
    expect(r.errors[0].line).toBe(2)
    expect(r.errors[0].kind).toBe('invalid-hdl')
    expect(r.errors[0].message).toMatch(/expected ';'/)
    expect(r.errors[0].message).not.toMatch(/ERROR/)
    expect(r.errors[0].message).not.toContain('\u001b')
    expect(r.log).toContain("expected ';'")
  })

  it('unknown top -> ok:false', async () => {
    const r = await synthCore(EXAMPLES[0].source, 'nope')
    expect(r.ok).toBe(false)
    if (!r.ok)
      expect(r.errors[0]).toMatchObject({ kind: 'invalid-hdl', message: expect.stringMatching(/nope/) })
  })

  it('latch -> ok:false naming the latch', async () => {
    const src = 'module l(input logic en, d, output logic q);\n  always_latch if (en) q = d;\nendmodule\n'
    const r = await synthCore(src)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.map((e) => e.message).join('\n')).toMatch(/DLATCH/)
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0].kind).toBe('unsupported-construct')
    expect(r.errors[0].message).toMatch(/^Latches aren't supported/)
  })

  it('256x8 memory: the gate flow maps it to flip-flops (no error)', async () => {
    const src =
      'module top(input clk,we,input [7:0] a,d,output reg [7:0] q); reg [7:0] m[0:255]; ' +
      'always @(posedge clk) begin if(we)m[a]<=d; q<=m[a];end endmodule'
    const r = await synthCore(src)
    if (!r.ok) throw new Error(JSON.stringify(r.errors))
    expect(Object.keys(r.netlist.modules[r.top].cells).length).toBeGreaterThan(2048)
  })

  it('keeps working after a failed run', async () => {
    await synthCore('module x(;')
    const r = await synthCore(EXAMPLES[0].source)
    expect(r.ok).toBe(true)
  })

  it('end-to-end: synth -> sim counter4', async () => {
    const ex = EXAMPLES.find((e) => e.name === 'counter4')!
    const r = await synthCore(ex.source)
    if (!r.ok) throw new Error(JSON.stringify(r.errors))
    const sim = createSimulator(r.netlist, r.top)
    const count = () =>
      sim.getOutputs().count.reduce<number>((a, b: Logic, i) => a | ((b === 1 ? 1 : 0) << i), 0)
    expect(sim.ports.find((p) => p.isClock)?.name).toBe('clk')
    for (let i = 1; i <= 20; i++) {
      sim.step()
      expect(count()).toBe(i % 16)
    }
    sim.setInput('rst', 1)
    sim.step()
    expect(count()).toBe(0)
  })
})
