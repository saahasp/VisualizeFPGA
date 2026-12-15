// Phase 7: whether a design can be shown from bundled results (unedited example, default options) or
// needs real tool runs. Pure.
import { EXAMPLES, type Example } from '../../shared/examples.ts'
import { matchExample, precomputedResults, type PrecomputedResults } from '../../shared/precomputed.ts'
import type { ShareFrontend } from './shareLink.ts'

/** What to synthesize with: the parser setting and (from a share link) an explicit top module. */
export interface FlowRequest {
  frontend: ShareFrontend
  top?: string
}

export type FlowPlan =
  { kind: 'precomputed'; example: Example; results: PrecomputedResults } | { kind: 'real' }

export function planFlows(
  source: string,
  req: FlowRequest,
  examples: readonly Example[] = EXAMPLES,
): FlowPlan {
  const example = matchExample(examples, source, req.top, { frontend: req.frontend })
  return example ? { kind: 'precomputed', example, results: precomputedResults(example) } : { kind: 'real' }
}
