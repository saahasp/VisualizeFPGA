import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import { createIce40Simulator, createSimulator } from '../sim/index.ts'
import { assertLockstep } from '../sim/lockstep.testutil.ts'
import { pnrCore } from './pnrCore.ts'

const RAM_SRC =
  'module top(input clk,we,input [7:0] a,d,output reg [7:0] q); reg [7:0] m[0:255]; ' +
  'always @(posedge clk) begin if(we)m[a]<=d; q<=m[a];end endmodule'

describe('pnrCore (Yosys + nextpnr-ice40 in Node)', () => {
  for (const ex of EXAMPLES) {
    it(`${ex.name}: places and routes on the HX1K`, async () => {
      const r = await pnrCore(ex.source, ex.name)
      if (!r.ok) throw new Error(JSON.stringify(r.errors))
      expect(r.design.top).toBe(ex.name)
      expect(r.design.device).toBe('iCE40-HX1K')
      expect(r.design.utilization.logicCells).toBeGreaterThan(0)
      const pins = Object.values(r.design.netlist.modules.top.ports).reduce((n, p) => n + p.bits.length, 0)
      expect(r.design.utilization.io).toBe(pins) // one SB_IO per port bit
      expect(r.design.nets.some((n) => n.routing.length > 0)).toBe(true)
      expect(r.log).toContain('Program finished normally')
      // Same seed as the fixture => same result.
      expect(r.design.utilization).toEqual(ex.placed.utilization)
    })
  }

  it('finds the top module automatically (hierarchical design)', async () => {
    const src = [
      'module inv(input logic a, output logic y); assign y = ~a; endmodule',
      'module wrap(input logic a, output logic y); inv u(.a(a), .y(y)); endmodule',
    ].join('\n')
    const r = await pnrCore(src)
    if (!r.ok) throw new Error(JSON.stringify(r.errors))
    expect(r.design.top).toBe('wrap')
    const sim = createIce40Simulator(r.design)
    expect(sim.getOutputs().y).toEqual([1])
    sim.setInput('a', 1)
    expect(sim.getOutputs().y).toEqual([0])
  })

  it('syntax error -> ok:false with the right line (from Yosys)', async () => {
    const r = await pnrCore('module bad(input logic a, output logic y);\n  assign y = a\nendmodule\n')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors[0]).toMatchObject({
      line: 2,
      kind: 'invalid-hdl',
      message: expect.stringMatching(/expected ';'/),
    })
    expect(r.errors[0].message).not.toContain('\u001b')
  })

  it('design that does not fit (I/O) -> too-large with pin counts', async () => {
    const r = await pnrCore(
      'module big(input logic [119:0] a, output logic [119:0] y); assign y = ~a; endmodule',
    )
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors).toEqual([
      {
        kind: 'too-large',
        message: 'Design too large for the iCE40-HX1K: it needs 240 I/O pins (the chip has 96).',
      },
    ])
    expect(r.log).toMatch(/ERROR: Unable to find a placement location/) // raw text stays in the log
  })

  it('24-bit multiplier -> too-large with logic-cell counts', async () => {
    const r = await pnrCore(readFileSync('tests/stress/mult24.sv', 'utf8'))
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0].kind).toBe('too-large')
    expect(r.errors[0].message).toMatch(
      /^Design too large for the iCE40-HX1K: it needs \d+ logic cells \(the chip has 1280\)/,
    )
  })

  it('block RAM -> placed and timed, simulation unavailable (unsupported-primitive)', async () => {
    const r = await pnrCore(RAM_SRC)
    if (!r.ok) throw new Error(JSON.stringify(r.errors))
    const u = r.design.unsimulated
    expect(u?.error).toEqual({
      kind: 'unsupported-primitive',
      message: expect.stringMatching(
        /^Simulation unavailable: block RAM \(SB_RAM40_4K \/ ICESTORM_RAM\) isn't supported by the simulator yet/,
      ),
    })
    expect(u?.cells.map((c) => c.type)).toEqual(['ICESTORM_RAM'])
    expect(u?.cells[0].bel.x === 3 || u?.cells[0].bel.x === 10).toBe(true) // a RAM column
    expect(r.design.cells.every((c) => c.type !== ('ICESTORM_RAM' as string))).toBe(true)
    expect(r.design.utilization.logicCells).toBeGreaterThan(0)
    expect(r.design.timing?.paths.length).toBeGreaterThan(0)
    expect(() => createIce40Simulator(r.design)).toThrow(/Simulation unavailable: block RAM/)
  })

  it('latch -> unsupported-construct (Yosys check), not invalid HDL', async () => {
    const r = await pnrCore(
      'module l(input logic en, d, output logic q); always_latch if (en) q = d; endmodule',
    )
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0].kind).toBe('unsupported-construct')
    expect(r.errors[0].message).toMatch(/^Latches aren't supported/)
  })

  it('unknown top -> ok:false', async () => {
    const r = await pnrCore(EXAMPLES[0].source, 'nope')
    expect(r.ok).toBe(false)
  })

  it('end-to-end: pnrCore(counter4) -> createIce40Simulator matches the gate-level sim', async () => {
    const ex = EXAMPLES.find((e) => e.name === 'counter4')!
    const r = await pnrCore(ex.source)
    if (!r.ok) throw new Error(JSON.stringify(r.errors))
    assertLockstep(createSimulator(ex.fixture, ex.name), createIce40Simulator(r.design), 42, 400)
  })
})
