// Example designs bundled with the app. Owned by the lead.
// Convention: file name == top module name.
import { parsePlacedDesign } from './placed.ts'
import type { PlacedDesign, YosysNetlist } from './types.ts'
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
import andGatePlaced from '../../tests/fixtures/ice40/and_gate.placed.json'
import fullAdderPlaced from '../../tests/fixtures/ice40/full_adder.placed.json'
import mux2Placed from '../../tests/fixtures/ice40/mux2.placed.json'
import counter4Placed from '../../tests/fixtures/ice40/counter4.placed.json'
import trafficPlaced from '../../tests/fixtures/ice40/traffic_light_fsm.placed.json'

export interface Example {
  /** Top module name, also the file name in examples/. */
  name: string
  source: string
  /** Pre-synthesized netlist (tests/fixtures/<name>.json), same script as runtime. */
  fixture: YosysNetlist
  /** Pre-placed iCE40 design (tests/fixtures/ice40/<name>.placed.json), same flow as runtime. */
  placed: PlacedDesign
}

export const EXAMPLES: readonly Example[] = [
  {
    name: 'and_gate',
    source: andGateSrc,
    fixture: andGateNet as YosysNetlist,
    placed: parsePlacedDesign(andGatePlaced as unknown as YosysNetlist<string>, 'and_gate'),
  },
  {
    name: 'full_adder',
    source: fullAdderSrc,
    fixture: fullAdderNet as YosysNetlist,
    placed: parsePlacedDesign(fullAdderPlaced as unknown as YosysNetlist<string>, 'full_adder'),
  },
  {
    name: 'mux2',
    source: mux2Src,
    fixture: mux2Net as YosysNetlist,
    placed: parsePlacedDesign(mux2Placed as unknown as YosysNetlist<string>, 'mux2'),
  },
  {
    name: 'counter4',
    source: counter4Src,
    fixture: counter4Net as YosysNetlist,
    placed: parsePlacedDesign(counter4Placed as unknown as YosysNetlist<string>, 'counter4'),
  },
  {
    name: 'traffic_light_fsm',
    source: trafficSrc,
    fixture: trafficNet as YosysNetlist,
    placed: parsePlacedDesign(trafficPlaced as unknown as YosysNetlist<string>, 'traffic_light_fsm'),
  },
]
