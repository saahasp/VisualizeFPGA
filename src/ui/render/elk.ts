// ELK (≈470 KB gzipped) is loaded on first use, not with the app, so precomputed example layouts can
// paint the first circuit before it arrives (Phase 7). One shared instance for every view.
import type { ELK } from 'elkjs/lib/elk-api.js'

let elkP: Promise<ELK> | undefined

export function getElk(): Promise<ELK> {
  if (!elkP) {
    elkP = import('elkjs/lib/elk.bundled.js').then((m) => new m.default())
    elkP.catch(() => (elkP = undefined))
  }
  return elkP
}
