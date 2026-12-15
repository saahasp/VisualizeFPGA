// SystemVerilog frontend policy (SPEC.md "Phase 5 — Frontend policy"), shared by every flow.
import type { FlowOptions, FrontendInfo, SynthError } from '../../shared/types.ts'
import type { SvFrontend } from '../../shared/yosys.ts'

export type Flow = 'gates' | 'ice40' | 'analysis'

/** Frontends to try, in order. Explicit choice = that one only; 'auto' = the flow's preferred order. */
export function frontendOrder(flow: Flow, opts?: FlowOptions): SvFrontend[] {
  const f = opts?.frontend ?? 'auto'
  if (f !== 'auto') return [f]
  // read_verilog keeps enum state names (enum_value_* attributes); slang parses far more SV.
  return flow === 'analysis' ? ['verilog', 'slang'] : ['slang', 'verilog']
}

type Result = ({ ok: true; log: string } & FrontendInfo) | { ok: false; errors: SynthError[]; log: string }

export interface Attempt<R extends Result> {
  result: R
  /**
   * True if the failure came from reading/elaborating the source (the Yosys run), so another frontend
   * may succeed. Later failures (no top module, disallowed cells, placement) are final.
   */
  retry: boolean
}

/**
 * Run `attempt` with each frontend in order until one succeeds. On success: `frontend` = the one used,
 * `warnings` = the first frontend's errors if a fallback was needed (else []). If all fail: the FIRST
 * frontend's result.
 */
export async function withFrontends<R extends Result>(
  order: SvFrontend[],
  attempt: (frontend: SvFrontend) => Promise<Attempt<R>>,
): Promise<R> {
  const first = await attempt(order[0])
  if (first.result.ok) return { ...first.result, frontend: order[0], warnings: [] }
  if (!first.retry) return first.result
  const firstErrors = first.result.errors
  for (const frontend of order.slice(1)) {
    const next = await attempt(frontend)
    if (next.result.ok) {
      const log = `${first.result.log}\n--- ${order[0]} failed; retried with ${frontend} ---\n${next.result.log}`
      return { ...next.result, log, frontend, warnings: firstErrors }
    }
    if (!next.retry) break
  }
  return first.result
}
