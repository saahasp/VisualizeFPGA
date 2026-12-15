// Phase 6 setup (lead): direct gate mapping can emit $_XNOR_; it must synthesize and simulate.
import { expect, it } from 'vitest'
import { synthCore } from '../synth/synthCore.ts'
import { createSimulator } from './index.ts'

it('a ~^ b synthesizes to $_XNOR_ and simulates', async () => {
  const r = await synthCore('module x(input logic a, b, output logic y); assign y = a ~^ b; endmodule')
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  expect(Object.values(r.netlist.modules.x.cells).map((c) => c.type)).toEqual(['$_XNOR_'])
  const sim = createSimulator(r.netlist, 'x')
  for (const [a, b, y] of [
    [0, 0, 1],
    [0, 1, 0],
    [1, 0, 0],
    [1, 1, 1],
  ] as const) {
    sim.setInput('a', a)
    sim.setInput('b', b)
    expect(sim.getOutputs().y, `${a}${b}`).toEqual([y])
  }
})
