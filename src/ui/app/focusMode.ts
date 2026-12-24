// Diagram Focus mode: hides the editor, timing strip and waveform so the diagram gets the window.
// Toggled by the toolbar button or the `f` key (when not typing); Escape leaves it.
import { useCallback, useEffect, useState } from 'react'
import { refitAllViews } from '../render/index.ts'

/** The parts of a KeyboardEvent the shortcut looks at (so it can be unit-tested without a DOM). */
export interface KeyLike {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  repeat?: boolean
  defaultPrevented?: boolean
  target: unknown
}

/** True when the key press goes into a text field (inputs, selects, Monaco's textarea, contenteditable). */
export function isTypingTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as { tagName?: string; isContentEditable?: boolean; closest?: (s: string) => unknown }
  const tag = el.tagName?.toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (el.isContentEditable) return true
  return !!el.closest?.('.monaco-editor')
}

/** What a key press means for Focus mode: toggle it, exit it, or nothing. */
export function focusKeyAction(e: KeyLike, focused: boolean): 'toggle' | 'exit' | null {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return null
  if (isTypingTarget(e.target)) return null
  if (e.key === 'f' || e.key === 'F') return 'toggle'
  if (e.key === 'Escape' && focused) return 'exit'
  return null
}

export function useFocusMode(): [boolean, () => void] {
  const [focused, setFocused] = useState(false)
  const set = useCallback((next: boolean | ((f: boolean) => boolean)) => {
    // Refit the diagrams to their new size even if the user had zoomed.
    refitAllViews()
    setFocused(next)
  }, [])
  const toggle = useCallback(() => set((f) => !f), [set])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = focusKeyAction(e, focused)
      if (!action) return
      e.preventDefault()
      set(action === 'exit' ? false : !focused)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [focused, set])

  return [focused, toggle]
}
