// Example designs bundled with the app. Owned by the lead.
// Convention: file name == top module name.
import type { YosysNetlist } from './types.ts'
import andGateSrc from '../../examples/and_gate.sv?raw'
import fullAdderSrc from '../../examples/full_adder.sv?raw'
import mux2Src from '../../examples/mux2.sv?raw'
import counter4Src from '../../examples/counter4.sv?raw'
import trafficSrc from '../../examples/traffic_light_fsm.sv?raw'
import andGateNet from '../../tests/fixtures/and_gate.json'
import fullAdderNet from '../../tests/fixtures/full_adder.json'
import mux2Net from '../../tests/fixtures/mux2.json'
import counter4Net from '../../tests/fixtures/counter4.json'
import trafficNet from '../../tests/fixtures/traffic_light_fsm.json'

export interface Example {
  /** Top module name, also the file name in examples/. */
  name: string
  source: string
  /** Pre-synthesized netlist (tests/fixtures/<name>.json), same script as runtime. */
  fixture: YosysNetlist
}

export const EXAMPLES: readonly Example[] = [
  { name: 'and_gate', source: andGateSrc, fixture: andGateNet as YosysNetlist },
  { name: 'full_adder', source: fullAdderSrc, fixture: fullAdderNet as YosysNetlist },
  { name: 'mux2', source: mux2Src, fixture: mux2Net as YosysNetlist },
  { name: 'counter4', source: counter4Src, fixture: counter4Net as YosysNetlist },
  { name: 'traffic_light_fsm', source: trafficSrc, fixture: trafficNet as YosysNetlist },
]
