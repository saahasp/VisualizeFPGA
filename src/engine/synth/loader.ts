// Phase 7: load each tool at most once at a time. Pure; used by the worker host and the main-thread client.

export interface Loader<K> {
  /**
   * Load `key` (or join the load in flight). Resolves true once loaded; false if loading failed, and the
   * next call tries again. Never rejects.
   */
  ensure(key: K): Promise<boolean>
  /** Forget every load (e.g. the worker was replaced). Loads in flight still settle their callers. */
  reset(): void
}

export function createLoader<K>(load: (key: K) => Promise<unknown>): Loader<K> {
  const loads = new Map<K, Promise<boolean>>()
  return {
    ensure(key) {
      const known = loads.get(key)
      if (known) return known
      const p = (async () => load(key))().then(
        () => true,
        () => {
          if (loads.get(key) === p) loads.delete(key) // failed: the next call retries
          return false
        },
      )
      loads.set(key, p)
      return p
    },
    reset() {
      loads.clear()
    },
  }
}
