// Test helper (not a test file): drive two simulators in lockstep and compare their outputs.
import { expect } from 'vitest'
import type { Simulator } from '../../shared/types.ts'

/** Small seeded PRNG (mulberry32) so failures are reproducible. */
export function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Drive both simulators with the same random actions and compare every output after every action.
 * The last few actions are included in failure messages.
 */
export function assertLockstep(a: Simulator, b: Simulator, seed: number, actions = 300): void {
  const portShape = (s: Simulator) => s.ports.map((p) => [p.name, p.direction, p.width, p.isClock])
  expect(portShape(b)).toEqual(portShape(a))
  const inputs = a.ports.filter((p) => p.direction === 'input' && !p.isClock)
  const rand = rng(seed)
  const log: string[] = ['power-up']
  const check = () => expect(b.getOutputs(), log.slice(-8).join(' -> ')).toEqual(a.getOutputs())
  check()
  for (let i = 0; i < actions; i++) {
    const r = rand()
    if (r < 0.02) {
      log.push('reset')
      a.reset()
      b.reset()
    } else if (r < 0.45 || inputs.length === 0) {
      log.push('step')
      a.step()
      b.step()
    } else {
      const port = inputs[Math.floor(rand() * inputs.length)]
      const value = Math.floor(rand() * 2 ** port.width)
      log.push(`${port.name}=${value}`)
      a.setInput(port.name, value)
      b.setInput(port.name, value)
    }
    check()
    expect(b.cycle).toBe(a.cycle)
  }
}
