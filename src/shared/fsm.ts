// FSM-D analysis (Phase 4): find state machines with Yosys and decode them. Owned by the lead.
// Pure module (type-only imports) so the engine worker, tests and fixture script share it.
import type {
  BitId,
  FsmInfo,
  FsmSignal,
  FsmState,
  FsmTransition,
  Logic,
  YosysModule,
  YosysNetlist,
} from './types.ts'
import { readCommand, type SvFrontend } from './yosys.ts'

/** Yosys writes the analysis netlist here (word-level cells plus one `$fsm` cell per state machine). */
export const ANALYSIS_FILE = 'analysis.json'

/**
 * Analysis script (reads design.sv like the other flows). Stops before any gate mapping, so the result
 * is word-level ($add, $mux, $eq, $dff, ...) and each FSM is one `$fsm` cell.
 * `opt -nodffe -nosdff` is required: plain `opt` folds the synchronous reset into $sdff and then
 * fsm_detect finds nothing. No fsm_recode: state codes must stay the source's (see buildYosysScript -nofsm).
 */
/**
 * `frontend` defaults to 'verilog' because only read_verilog records enum (state) names; run with 'slang'
 * when that fails (see SPEC Phase 5 for the fallback policy).
 */
export function buildAnalysisScript(top?: string, frontend: SvFrontend = 'verilog'): string {
  const hier = top ? `hierarchy -top ${top}` : 'hierarchy -auto-top'
  return [
    readCommand(frontend),
    hier,
    'proc',
    'flatten',
    'opt -nodffe -nosdff',
    'fsm_detect',
    'fsm_extract',
    'fsm_opt',
    'opt_clean',
    `write_json ${ANALYSIS_FILE}`,
  ].join('; ')
}

const int = (bin: string) => parseInt(bin, 2)
const strip = (name: string) => name.replace(/^\\/, '')

/** Name a single net for display: prefer user names (hide_name 0), else the driving cell's type + line. */
function signalFor(mod: YosysModule<string>, bit: BitId | string): FsmSignal {
  if (typeof bit !== 'number') return { label: `'${bit}'`, net: null, index: 0, kind: 'internal' }
  let best: FsmSignal | null = null
  for (const [name, n] of Object.entries(mod.netnames)) {
    const index = n.bits.indexOf(bit)
    if (index < 0) continue
    const label = n.bits.length === 1 ? name : `${name}[${index}]`
    const kind = name in mod.ports ? 'port' : n.hide_name ? 'internal' : 'named'
    const cand: FsmSignal = { label, net: name, index, kind }
    const rank = (s: FsmSignal) => (s.kind === 'port' ? 0 : s.kind === 'named' ? 1 : 2)
    if (!best || rank(cand) < rank(best)) best = cand
  }
  if (best && best.kind === 'internal') {
    // e.g. "$d.sv:29$eq$2_Y" -> "$eq @ line 29": friendlier than Yosys's generated names.
    const driver = Object.values(mod.cells).find((c) =>
      Object.entries(c.connections).some(
        ([pin, bits]) => c.port_directions[pin] === 'output' && bits.includes(bit),
      ),
    )
    const line = /:(\d+)\./.exec(driver?.attributes.src ?? '')?.[1]
    if (driver) best.label = `${driver.type}${line ? ` @ line ${line}` : ''}`
  }
  return best ?? { label: `net ${bit}`, net: null, index: 0, kind: 'internal' }
}

/**
 * Decode every `$fsm` cell of `netlist.modules[top]` (output of buildAnalysisScript).
 * Encoding (verified against `fsm_info` on traffic_light_fsm, gcd, vending_machine — 28/28 transitions):
 * STATE_TABLE and TRANS_TABLE are MSB-first strings of fixed-width entries, entry 0 LAST. A transition
 * entry is `state_in | ctrl_in | state_out | ctrl_out` (in that text order, each MSB-first), with state
 * fields STATE_NUM_LOG2 wide. State names come from the cell's `enum_value_<code>` attributes.
 */
export function parseFsms(netlist: YosysNetlist<string>, top: string): FsmInfo[] {
  const mod = netlist.modules[top]
  if (!mod) throw new Error(`module "${top}" not in analysis netlist`)
  const out: FsmInfo[] = []
  for (const [cellName, c] of Object.entries(mod.cells)) {
    if (c.type !== '$fsm') continue
    const p = c.parameters
    const stateBits = int(p.STATE_BITS)
    const nStates = int(p.STATE_NUM)
    const log2 = int(p.STATE_NUM_LOG2)
    const inW = int(p.CTRL_IN_WIDTH)
    const outW = int(p.CTRL_OUT_WIDTH)
    const nTrans = int(p.TRANS_NUM)
    const resetIndex = /^[01]+$/.test(p.STATE_RST) ? int(p.STATE_RST) : null
    const chunk = (s: string, i: number, w: number) => s.slice(s.length - (i + 1) * w, s.length - i * w)

    const states: FsmState[] = []
    for (let i = 0; i < nStates; i++) {
      const code = chunk(p.STATE_TABLE, i, stateBits)
      const name = c.attributes[`enum_value_${code}`]
      states.push({ code, name: name ? strip(name) : null, reset: i === resetIndex })
    }

    // CTRL_IN/CTRL_OUT bit lists are LSB-first; table fields are MSB-first text -> reverse to align.
    const lsbFirst = (s: string) => [...s].reverse()
    const transitions: FsmTransition[] = []
    const w = 2 * log2 + inW + outW
    for (let i = 0; i < nTrans; i++) {
      const e = chunk(p.TRANS_TABLE, i, w)
      const from = int(e.slice(0, log2))
      const when = lsbFirst(e.slice(log2, log2 + inW)) as ('0' | '1' | '-')[]
      const to = int(e.slice(log2 + inW, 2 * log2 + inW))
      const outputs = lsbFirst(e.slice(2 * log2 + inW)).map((b) =>
        b === '1' ? 1 : b === '0' ? 0 : 'x',
      ) as Logic[]
      transitions.push({ from, to, when, outputs })
    }

    out.push({
      cell: cellName,
      name: strip(p.NAME ?? cellName),
      stateBits,
      states,
      resetState: resetIndex,
      inputs: (c.connections.CTRL_IN ?? []).map((b) => signalFor(mod, b)),
      outputs: (c.connections.CTRL_OUT ?? []).map((b) => signalFor(mod, b)),
      transitions,
    })
  }
  return out
}

/**
 * Index into `fsm.states` of the current state, read from the gate-level simulator: the bits of the
 * netname `fsm.name` (e.g. "state") in the gate-level netlist (built with `synth -nofsm`, so the codes
 * match). null if that net is missing, any bit is 'x', or the code is not a known state.
 */
export function currentStateIndex(
  fsm: FsmInfo,
  gateNetlist: YosysNetlist,
  top: string,
  values: ReadonlyMap<BitId, Logic>,
): number | null {
  const net = gateNetlist.modules[top]?.netnames[fsm.name]
  if (!net || net.bits.length !== fsm.stateBits) return null
  let code = ''
  for (const b of net.bits) {
    const v = typeof b === 'number' ? values.get(b) : b === '0' || b === '1' ? Number(b) : 'x'
    if (v !== 0 && v !== 1) return null
    code = String(v) + code // bits are LSB-first; codes are MSB-first
  }
  const i = fsm.states.findIndex((s) => s.code === code)
  return i < 0 ? null : i
}
