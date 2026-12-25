// What the views show of the two simulators at one moment, and the "continued from the past" note. Pure.
import type { BitId, Logic, Simulator } from '../../shared/types.ts'
import type { PerformResult, Timeline } from './timeline.ts'

export interface Snapshot {
  values: ReadonlyMap<BitId, Logic>
  /** Values before the last clock step (only right after a step), for the FSM-D transition animation. */
  previousValues?: ReadonlyMap<BitId, Logic>
  iceValues: ReadonlyMap<BitId, Logic>
  ports: Record<string, Logic[]>
  cycle: number
  /** Output ports on which the iCE40 simulator disagrees with the gate-level one. */
  mismatch: string[]
}

export const EMPTY_SNAPSHOT: Snapshot = {
  values: new Map(),
  iceValues: new Map(),
  ports: {},
  cycle: 0,
  mismatch: [],
}

/** Output ports whose values differ between the two simulators. */
export function outputMismatch(gate: Simulator, ice: Simulator): string[] {
  const g = gate.getOutputs()
  const i = ice.getOutputs()
  return Object.keys(g).filter((k) => JSON.stringify(g[k]) !== JSON.stringify(i[k]))
}

/** Read both simulators. `prev` is kept as `previousValues` when `stepped` (FSM-D transition animation). */
export function takeSnapshot(tl: Pick<Timeline, 'sim' | 'ice'>, prev: Snapshot, stepped = false): Snapshot {
  const { sim, ice } = tl
  return {
    values: new Map(sim.getWireValues()),
    previousValues: stepped ? prev.values : undefined,
    iceValues: ice ? new Map(ice.getWireValues()) : new Map(),
    ports: sim.getPortValues(),
    cycle: sim.cycle,
    mismatch: ice ? outputMismatch(sim, ice) : [],
  }
}

/** "Continued from cycle 3 (sample #3); 2 later samples were dropped." */
export function continuedNote(c: NonNullable<PerformResult['continuedFrom']>): string {
  return `Continued from cycle ${c.cycle} (sample #${c.sample}); ${c.dropped} later sample${c.dropped === 1 ? ' was' : 's were'} dropped.`
}
