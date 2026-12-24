import { useEffect, useRef, type RefObject } from 'react'

/** A ref that always holds the latest render's `value` (for stable callbacks that read current state). */
export function useLatest<T>(value: T): RefObject<T> {
  const ref = useRef(value)
  useEffect(() => {
    ref.current = value
  })
  return ref
}
