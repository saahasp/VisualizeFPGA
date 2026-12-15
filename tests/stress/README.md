# Stress designs (Phase 8)

Not examples (not in the dropdown, no fixtures). Use them to test that big designs stay usable.
Measured before Phase 8 (production build, Dec 2026):

| Design      | Gates | iCE40 LCs     | Gate layout (current ELK options)             |
| ----------- | ----- | ------------- | --------------------------------------------- |
| `cpu8.sv`   | 157   | 62            | 7.5 s, on the main thread (page frozen)       |
| `mult8.sv`  | 348   | 144           | 5.4–7.2 s, on the main thread (page frozen)   |
| `mult16.sv` | 1534  | 657           | **fails**: "Maximum call stack size exceeded" |
| `mult24.sv` | 3504  | (96+ IO: n/a) | not tried in the browser (same failure)       |

The cause is `elk.layered.nodePlacement.strategy: NETWORK_SIMPLEX` plus running `elk.bundled.js` on the
main thread. With `BRANDES_KOEPF`: mult8 0.41 s, mult16 3.2 s; adding `elk.layered.thoroughness: 1`:
mult8 0.16 s, mult16 0.9 s, mult24 1.8 s (Node). The simulator is not a bottleneck (<0.2 ms per input
change on mult16), and the FPGA and FSM-D views of mult16 are fine (205 ms, no long tasks).
