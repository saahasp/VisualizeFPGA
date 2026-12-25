// Toolbar "Advanced" popover: the rarely changed controls (parser choice) and background download status,
// kept out of the main toolbar so it fits on one row.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronIcon, SlidersIcon } from './toolbarIcons.tsx'

export interface AdvancedOption<T extends string> {
  value: T
  label: string
}

export interface AdvancedMenuProps<T extends string> {
  parser: T
  parserOptions: readonly AdvancedOption<T>[]
  onParserChange: (p: T) => void
  /** What the last synthesis actually used (e.g. "slang", "precomputed example"). */
  usedBadge?: { text: string; title: string; fallback: boolean } | null
  /** Download status lines for the synthesizer / FPGA tools. */
  tools: readonly { t: string; state: string; text: string }[]
  toolsTitle: string
  children?: ReactNode
}

export function AdvancedMenu<T extends string>(props: AdvancedMenuProps<T>) {
  const { parser, parserOptions, onParserChange, usedBadge, tools, toolsTitle, children } = props
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      setOpen(false)
    }
    window.addEventListener('pointerdown', onDown)
    // Capture, so Escape closes the menu before other window shortcuts (Focus mode) see it.
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  const downloading = tools.some((x) => x.state === 'downloading')
  const failed = tools.some((x) => x.state === 'failed')

  return (
    <div className="adv" ref={root}>
      <button
        type="button"
        className={`btn${open ? ' on' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        title="Advanced: parser, tool downloads and keyboard shortcuts"
        aria-label="Advanced settings"
      >
        <span className="adv-icon" aria-hidden="true">
          <SlidersIcon />
        </span>
        <span className="adv-text">Advanced</span>
        {downloading && <span className="spinner" />}
        {(failed || usedBadge?.fallback) && <span className="warn">!</span>}
        <span className="caret" aria-hidden="true">
          <ChevronIcon />
        </span>
      </button>
      {open && (
        <div className="adv-pop" role="dialog" aria-label="Advanced settings">
          <label className="adv-row">
            <span className="adv-label">SystemVerilog parser</span>
            <select
              value={parser}
              onChange={(e) => onParserChange(e.target.value as T)}
              title="Yosys frontend used to read the design"
            >
              {parserOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <p className="adv-hint">
            Auto tries slang first and falls back to read_verilog.
            {usedBadge && (
              <>
                {' '}
                Last run:{' '}
                <span className={`fe-badge${usedBadge.fallback ? ' fallback' : ''}`} title={usedBadge.title}>
                  {usedBadge.text}
                </span>
              </>
            )}
          </p>
          {tools.length > 0 && (
            <div className="adv-row adv-tools" title={toolsTitle}>
              <span className="adv-label">Tools</span>
              {tools.map((x) => (
                <span key={x.t} className={`tool tool-${x.state}`}>
                  {x.text}
                </span>
              ))}
            </div>
          )}
          {children}
        </div>
      )}
    </div>
  )
}
