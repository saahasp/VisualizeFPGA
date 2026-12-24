// Pure place-and-route core: Yosys synth_ice40 -> nextpnr-ice40 -> PlacedDesign.
// No DOM/worker APIs, so it runs both in Node (tests) and inside the Web Worker.
import { runNextpnrIce40 } from '@yowasp/nextpnr-ice40'
import { runYosys } from '@yowasp/yosys'
import {
  buildIce40YosysScript,
  buildNextpnrArgs,
  ICE40_PLACED_FILE,
  ICE40_REPORT_FILE,
  ICE40_SYNTH_FILE,
} from '../../shared/ice40.ts'
import { parsePlacedDesign } from '../../shared/placed.ts'
import type { FlowOptions, PnrResult, SynthProgress, YosysNetlist } from '../../shared/types.ts'
import { sortPortsBySource, type SvFrontend, YOSYS_INPUT_FILE } from '../../shared/yosys.ts'
import { type Attempt, frontendOrder, withFrontends } from '../synth/frontend.ts'
import { classifyErrors } from '../synth/classify.ts'
import { runTool } from '../synth/runTool.ts'
import { findTop, YOSYS_LOG_FILE } from '../synth/synthCore.ts'

export interface PnrCoreOptions extends FlowOptions {
  /** Yosys download progress (first run only). */
  onYosysProgress?: SynthProgress
  /** nextpnr-ice40 download progress (first run only). */
  onNextpnrProgress?: SynthProgress
  seed?: number
  /** Phase 7: awaited just before nextpnr runs (the worker joins a nextpnr preload in flight here). */
  beforeNextpnr?: () => Promise<unknown>
}

const join = (...logs: string[]) => logs.filter(Boolean).join('\n')

/**
 * Synthesize for iCE40 and place & route on the HX1K, following the frontend policy (`opts.frontend`,
 * default 'auto' = slang then read_verilog; only the Yosys stage is retried). Never throws for user
 * errors (syntax errors, designs that don't fit or can't be placed): those return ok:false. Throws only
 * if a tool fails to load.
 */
export async function pnrCore(source: string, top?: string, opts: PnrCoreOptions = {}): Promise<PnrResult> {
  return withFrontends<PnrResult>(frontendOrder('ice40', opts), (frontend) =>
    pnrOnce(source, top, frontend, opts),
  )
}

async function pnrOnce(
  source: string,
  top: string | undefined,
  frontend: SvFrontend,
  opts: PnrCoreOptions,
): Promise<Attempt<PnrResult>> {
  const syn = await runTool({
    name: 'Yosys',
    run: runYosys,
    args: ['-q', '-l', YOSYS_LOG_FILE, '-p', buildIce40YosysScript(top, frontend)],
    files: { [YOSYS_INPUT_FILE]: source },
    logFile: YOSYS_LOG_FILE,
    onProgress: opts.onYosysProgress,
  })
  if (!syn.ok)
    return { result: { ...syn, errors: classifyErrors(syn.errors, 'yosys', syn.log) }, retry: true }
  const final = (result: PnrResult): Attempt<PnrResult> => ({ result, retry: false })
  const synthJson = syn.files[ICE40_SYNTH_FILE]
  if (typeof synthJson !== 'string') {
    return final({ ok: false, errors: [{ message: `Yosys produced no ${ICE40_SYNTH_FILE}` }], log: syn.log })
  }
  // synth_ice40 output also holds blackbox library modules; the design is the one marked `top`.
  const synthNetlist = JSON.parse(synthJson) as YosysNetlist<string>
  const topName = findTop(synthNetlist, top)
  if (topName === undefined) {
    const message = top ? `Top module "${top}" not found` : 'Could not determine the top module'
    return final({ ok: false, errors: [{ message, kind: 'invalid-hdl' }], log: syn.log })
  }
  // Declaration order for the placed design's ports (slang may reorder struct/enum-typed ports).
  sortPortsBySource(synthNetlist.modules[topName])
  const portOrder = Object.keys(synthNetlist.modules[topName].ports)

  await opts.beforeNextpnr?.()
  const pnr = await runTool({
    name: 'nextpnr',
    run: runNextpnrIce40,
    args: buildNextpnrArgs(opts.seed),
    files: { [ICE40_SYNTH_FILE]: synthJson },
    onProgress: opts.onNextpnrProgress,
  })
  const log = join(syn.log, pnr.log)
  if (!pnr.ok) return final({ ok: false, errors: classifyErrors(pnr.errors, 'nextpnr', pnr.log), log })
  const placedJson = pnr.files[ICE40_PLACED_FILE]
  if (typeof placedJson !== 'string') {
    return final({ ok: false, errors: [{ message: `nextpnr produced no ${ICE40_PLACED_FILE}` }], log })
  }
  try {
    // Phase 10 (lead): nextpnr's --report becomes design.timing.
    const reportJson = pnr.files[ICE40_REPORT_FILE]
    const report = typeof reportJson === 'string' ? JSON.parse(reportJson) : undefined
    const design = parsePlacedDesign(
      JSON.parse(placedJson) as YosysNetlist<string>,
      topName,
      portOrder,
      report,
    )
    return final({ ok: true, design, log })
  } catch (e) {
    return final({ ok: false, errors: [{ message: e instanceof Error ? e.message : String(e) }], log })
  }
}
