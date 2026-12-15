import { useEffect, useState } from 'react'

/** Resolve an async (memoized) layout for `key`; stale results for older keys are ignored. */
export function useLayout<K extends object, T>(key: K | null, run: (key: K) => Promise<T>) {
  const [st, setSt] = useState<{ key: K | null; value?: T; error?: string }>({ key: null })
  useEffect(() => {
    if (!key) return
    let live = true
    run(key).then(
      (value) => live && setSt({ key, value }),
      (e: unknown) => live && setSt({ key, error: e instanceof Error ? e.message : String(e) }),
    )
    return () => {
      live = false
    }
  }, [key, run])
  return st.key === key ? { value: st.value, error: st.error } : { value: undefined, error: undefined }
}

const ids = new WeakMap<object, number>()
let nextId = 1
/** Stable id per object (e.g. per values map), used to restart CSS animations on every new sample. */
export function objectId(o: object | undefined): number {
  if (!o) return 0
  let id = ids.get(o)
  if (!id) ids.set(o, (id = nextId++))
  return id
}
