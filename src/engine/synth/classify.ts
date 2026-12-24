// Classify flow errors into ErrorKind with plain-English messages (audit finding 6). Pure: used by
// synthCore and pnrCore in Node and in the worker.
import { ICE40_DEVICE } from '../../shared/ice40.ts'
import type { SynthError } from '../../shared/types.ts'

/** Which tool produced the errors: Yosys reading/elaborating/mapping, or nextpnr placing/routing. */
export type ErrorStage = 'yosys' | 'nextpnr'

export const LATCH_RE =
  /\$_?(?:DLATCH|DLATCHSR|SR|ADLATCH)\w*|\$(?:dlatch|adlatch|sr)\b|D latches are not supported/
export const LATCH_HELP =
  "Latches aren't supported: some signal keeps its old value when an always block doesn't assign it " +
  '(always_latch, or a combinational always block with a missing else/default). Assign it on every ' +
  'path, or make it a clocked register with always_ff @(posedge clk).'

/** Plain names for nextpnr's resource types ("Info: ICESTORM_LC: 1536/ 1280 120%"). */
const RESOURCE: Record<string, string> = {
  ICESTORM_LC: 'logic cells',
  ICESTORM_RAM: 'block RAMs',
  SB_IO: 'I/O pins',
  SB_GB: 'global (clock) buffers',
  ICESTORM_PLL: 'PLLs',
  SB_WARMBOOT: 'warm-boot blocks',
}

export interface ResourceUse {
  type: string
  used: number
  total: number
}

/** nextpnr's "Device utilisation" lines from its log. */
export function parseUtilisation(log: string): ResourceUse[] {
  const out: ResourceUse[] = []
  for (const m of log.matchAll(/^Info:\s+(\w+):\s+(\d+)\/\s*(\d+)\s+\d+%/gm)) {
    out.push({ type: m[1], used: Number(m[2]), total: Number(m[3]) })
  }
  return out
}

const resourceName = (t: string) => RESOURCE[t] ?? `${t} sites`

function tooLargeMessage(log: string, raw: string[]): string {
  const device = ICE40_DEVICE.name
  const over = parseUtilisation(log).filter((r) => r.used > r.total)
  if (over.length) {
    const parts = over.map((r) => `${r.used} ${resourceName(r.type)} (the chip has ${r.total})`)
    return `Design too large for the ${device}: it needs ${parts.join(' and ')}.`
  }
  for (const m of raw) {
    const t = /no BELs remaining to implement cell type '([^']+)'/.exec(m)?.[1]
    if (t) return `Design too large for the ${device}: it needs more ${resourceName(t)} than the chip has.`
  }
  return `Design too large for the ${device}: nextpnr couldn't find a place for every cell.`
}

/** runTool's fallbacks when a tool died without an ERROR: line: not the user's fault, leave unclassified. */
const isToolFailure = (m: string) => /crashed internally|exited with status/.test(m)

const isPlacementFailure = (m: string) =>
  /no BELs remaining|Unable to find a placement location|Unable to place cell|failed to place/i.test(m)
const isRoutingFailure = (m: string) => /fail(ed)? to route|routing failed|Router.* failed/i.test(m)

/**
 * Give every error a `kind` and, where the tool's text is cryptic, a plain-English message (the raw text
 * stays in the log). Already-classified errors are kept as they are.
 * - Yosys stage: latch errors -> 'unsupported-construct'; any other error -> 'invalid-hdl'.
 * - nextpnr stage: placement capacity / routing failures -> 'too-large' (with counts from `log`).
 */
export function classifyErrors(errors: SynthError[], stage: ErrorStage, log: string): SynthError[] {
  if (stage === 'nextpnr') {
    const raw = errors.map((e) => e.message)
    if (errors.some((e) => !e.kind && isPlacementFailure(e.message))) {
      return [{ message: tooLargeMessage(log, raw), kind: 'too-large' }]
    }
    if (errors.some((e) => !e.kind && isRoutingFailure(e.message))) {
      const message = `Design too large for the ${ICE40_DEVICE.name}: it was placed, but the chip ran out of wires to route it.`
      return [{ message, kind: 'too-large' }]
    }
    return errors
  }
  // Yosys: a latch shows up as a legalization error (gate flow) or as a `check -assert` problem (iCE40).
  const latch = errors.some((e) => LATCH_RE.test(e.message)) || isIce40LatchCheck(errors, log)
  if (latch) {
    const detail = errors.find((e) => LATCH_RE.test(e.message))?.message
    const message = detail ? `${LATCH_HELP} (Yosys: ${detail})` : LATCH_HELP
    const line = errors.find((e) => e.line !== undefined)?.line
    return [
      line === undefined
        ? { message, kind: 'unsupported-construct' }
        : { message, line, kind: 'unsupported-construct' },
    ]
  }
  return errors.map((e) => (e.kind || isToolFailure(e.message) ? e : { ...e, kind: 'invalid-hdl' }))
}

/** synth_ice40's final `check -assert` fails on a latch with "Warning: Cell … is a latch of type $_DLATCH_P_". */
function isIce40LatchCheck(errors: SynthError[], log: string): boolean {
  return errors.some((e) => /problems? in 'check -assert'/.test(e.message)) && /is a latch of type/.test(log)
}
