// First-minute guide for the counter example: progress logic and the remembered dismissal.

export const TRY_THIS_KEY = 'fpga-visualizer.try-this-dismissed'

/** Minimal storage interface (localStorage, or a fake in tests). */
export interface KeyValueStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function defaultStore(): KeyValueStore | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined // storage disabled
  }
}

export function isTryThisDismissed(store = defaultStore()): boolean {
  try {
    return store?.getItem(TRY_THIS_KEY) === '1'
  } catch {
    return false
  }
}

export function dismissTryThis(store = defaultStore()) {
  try {
    store?.setItem(TRY_THIS_KEY, '1')
  } catch {
    // storage disabled: the card just comes back next visit
  }
}

/** What the app currently shows, sampled each render. */
export interface TryThisInput {
  /** The testbench has run (any result). */
  ran: boolean
  /** Viewing an earlier moment (time travel). */
  past: boolean
  /** The counter's current value (null if unknown), and the shown cycle. */
  count: number | null
  cycle: number
}

export interface TryThisProgress {
  ran: boolean
  rewound: boolean
  wrapped: boolean
  /** The previous sample, to see a 15 → 0 step. */
  last?: { count: number | null; cycle: number }
}

export const TRY_THIS_STEPS: readonly {
  key: 'ran' | 'rewound' | 'wrapped'
  title: string
  detail: string
}[] = [
  { key: 'ran', title: 'Run tests', detail: 'Press ▶ Run tests above the editor; all six checks pass.' },
  {
    key: 'rewound',
    title: 'Click “line 8” in the results',
    detail: 'The check count == 15 rewinds the whole view to cycle 16.',
  },
  {
    key: 'wrapped',
    title: 'Step once: count wraps 15 → 0',
    detail: 'Press Step in the toolbar. A 4-bit register can only hold 0–15.',
  },
]

export const NO_PROGRESS: TryThisProgress = { ran: false, rewound: false, wrapped: false }

/** Advance the guide. Steps are checked in order and stay checked. */
export function advanceTryThis(prev: TryThisProgress, now: TryThisInput): TryThisProgress {
  const ran = prev.ran || now.ran
  const rewound = prev.rewound || (ran && now.past)
  const stepped = !now.past && now.count === 0 && prev.last?.count === 15 && now.cycle === prev.last.cycle + 1
  const wrapped = prev.wrapped || (rewound && stepped)
  const last = prev.last?.count === now.count && prev.last.cycle === now.cycle ? prev.last : now
  return { ran, rewound, wrapped, last: { count: last.count, cycle: last.cycle } }
}

export function sameProgress(a: TryThisProgress, b: TryThisProgress) {
  return (
    a.ran === b.ran &&
    a.rewound === b.rewound &&
    a.wrapped === b.wrapped &&
    a.last?.count === b.last?.count &&
    a.last?.cycle === b.last?.cycle
  )
}
