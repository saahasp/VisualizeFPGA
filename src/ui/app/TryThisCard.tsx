// First-minute guide for the counter example: three steps, dismissible (remembered in localStorage).
import { useState } from 'react'
import {
  advanceTryThis,
  NO_PROGRESS,
  sameProgress,
  TRY_THIS_STEPS,
  type TryThisInput,
  type TryThisProgress,
} from './tryThis.ts'

export function TryThisCard({ input, onDismiss }: { input: TryThisInput; onDismiss: () => void }) {
  const [done, setDone] = useState<TryThisProgress>(NO_PROGRESS)
  // Derived from what the app shows; updated during render (React's "previous props" pattern).
  const next = advanceTryThis(done, input)
  if (!sameProgress(next, done)) setDone(next)
  const current = TRY_THIS_STEPS.findIndex((s) => !done[s.key])

  return (
    <aside className="try-this" aria-label="Try this">
      <b className="try-title">Try this</b>
      <ol>
        {TRY_THIS_STEPS.map((s, i) => (
          <li key={s.key} className={done[s.key] ? 'done' : i === current ? 'current' : ''} title={s.detail}>
            <span className="try-num">{done[s.key] ? '✓' : i + 1}</span>
            {s.title}
          </li>
        ))}
      </ol>
      {current === -1 && <span className="try-foot">Done: a 4-bit register only holds 0–15.</span>}
      <button
        type="button"
        className="link"
        onClick={onDismiss}
        aria-label="Dismiss the guide"
        title="Dismiss"
      >
        ×
      </button>
    </aside>
  )
}
