// Phase 10: the Timing strip — max clock / delay (FPGA), logic depth (gates), the critical-path toggle,
// path pickers and the FPGA step list. All numbers come from src/shared/timing.ts via timingView.ts.
import { useState } from 'react'
import type {
  GateDepthReport,
  GatePath,
  PathKind,
  SynthError,
  TimingPath,
  TimingReport,
  YosysModule,
} from '../../shared/types.ts'
import {
  FMAX_NOTE,
  fpgaSummary,
  gateSummary,
  KIND_LABEL,
  pnrFailureReason,
  STEP_LABEL,
  stepRows,
  type StepRow,
} from './timingView.ts'
import './TimingPanel.css'

export type TimingFpgaState =
  | { status: 'idle' }
  | { status: 'running' }
  | { status: 'ok'; report: TimingReport | undefined }
  | { status: 'failed'; errors: SynthError[] }

export interface TimingPanelProps {
  fpga: TimingFpgaState
  /** The selected FPGA path (critical by default). */
  fpgaPath: TimingPath | undefined
  onPickFpgaKind: (kind: PathKind) => void
  /** Gate depth of the gate-level design; null before synthesis. */
  gates: { report: GateDepthReport; mod: YosysModule | undefined } | null
  gatePath: GatePath | undefined
  onPickGateKind: (kind: PathKind) => void
  show: boolean
  onShowChange: (show: boolean) => void
  /** A step of the FPGA path was clicked. */
  onStep: (row: StepRow) => void
}

const ns = (v: number) => v.toFixed(2)

/**
 * Purely visual: splits a headline like "Est. Fmax 448 MHz" or "Input → output 6.12 ns" into its label,
 * number and unit so the number can be set large. The rendered text is unchanged.
 */
function Metric({ text }: { text: string }) {
  const m = /^(.*\S)\s+(\d[\d.]*)\s+(MHz|ns)$/.exec(text)
  if (!m) return <b className="tm-metric">{text}</b>
  return (
    <b className="tm-metric">
      <span className="tm-metric-k">{m[1]}</span> <span className="tm-metric-v">{m[2]}</span>{' '}
      <span className="tm-metric-u">{m[3]}</span>
    </b>
  )
}

/** Purely visual: sets the leading "37.3×" of the headroom text in bold. */
function Headroom({ text, slow }: { text: string; slow: boolean }) {
  const m = /^(\d[\d.]*×)(.*)$/.exec(text)
  return (
    <span className={`tm-chip ${slow ? 'tm-slow' : 'tm-ok'}`} title={text}>
      {m ? (
        <>
          <b>{m[1]}</b>
          {m[2]}
        </>
      ) : (
        text
      )}
    </span>
  )
}

function FpgaSummaryText({ fpga, path }: { fpga: TimingFpgaState; path: TimingPath | undefined }) {
  if (fpga.status === 'idle') return <span className="muted">not placed yet</span>
  if (fpga.status === 'running')
    return (
      <span className="muted">
        <span className="spinner" /> placing &amp; routing…
      </span>
    )
  if (fpga.status === 'failed') {
    return (
      <span className="tm-failed" title={fpga.errors.map((e) => e.message).join('\n')}>
        <b>No FPGA timing.</b> {pnrFailureReason(fpga.errors)}
      </span>
    )
  }
  const s = fpga.report && fpgaSummary(fpga.report, path)
  if (!s) return <span className="muted">no timing report</span>
  return (
    <span className="tm-summary">
      <span title={s.headroom !== null ? FMAX_NOTE : undefined}>
        <Metric text={s.headline} />
      </span>{' '}
      <span className="muted tm-detail" title={s.detail}>
        ({s.detail})
      </span>
      {s.headroom && (
        <>
          <span className="tm-dot"> · </span>
          <Headroom text={s.headroom} slow={s.tooSlow} />
        </>
      )}
    </span>
  )
}

/** Purely visual: sets the gate count of "4 gates (a → b)" as a mono number. */
function GateText({ text }: { text: string }) {
  const m = /^(\d+)( gates?)(.*)$/.exec(text)
  if (!m) return <span className="tm-gate-v">{text}</span>
  return (
    <span className="tm-gate-v" title={text}>
      <b className="tm-metric-v tm-metric-v-sm">{m[1]}</b>
      {m[2]}
      <span className="muted">{m[3]}</span>
    </span>
  )
}

export function TimingPanel(p: TimingPanelProps) {
  const [open, setOpen] = useState(false)
  const report = p.fpga.status === 'ok' ? p.fpga.report : undefined
  const rows = p.fpgaPath ? stepRows(p.fpgaPath) : []
  const canShow = !!p.fpgaPath || !!p.gatePath

  return (
    <div className={`timing-panel${open ? ' open' : ''}`}>
      <div className="tm-head">
        <button type="button" className="link tm-title" onClick={() => setOpen((o) => !o)}>
          <span className="tm-caret" aria-hidden="true">
            {open ? '▾' : '▸'}
          </span>{' '}
          Timing
        </button>
        <span className="tm-part" data-testid="timing-fpga">
          <span className="tm-label">FPGA</span>
          <FpgaSummaryText fpga={p.fpga} path={p.fpgaPath} />
        </span>
        <span className="tm-part" data-testid="timing-gates">
          <span className="tm-label">Gates</span>
          {p.gatePath ? (
            <span className="tm-summary">
              <b className="tm-gate-k">Deepest logic:</b>{' '}
              <GateText text={gateSummary(p.gates?.mod, p.gatePath)} />
            </span>
          ) : (
            <span className="muted">{p.gates ? 'no gates between ports or registers' : '—'}</span>
          )}
        </span>
        <label
          className={`tm-toggle${p.show ? ' on' : ''}`}
          title="Light up the path in the views and editor"
        >
          <input
            type="checkbox"
            checked={p.show}
            disabled={!canShow}
            onChange={(e) => p.onShowChange(e.target.checked)}
          />
          <span>Show critical path</span>
        </label>
      </div>
      {open && (
        <div className="tm-body">
          <div className="tm-col tm-fpga">
            {report && report.paths.length > 0 && (
              <label className="tm-pick">
                FPGA path
                <select
                  value={p.fpgaPath?.kind}
                  onChange={(e) => p.onPickFpgaKind(e.target.value as PathKind)}
                  aria-label="FPGA timing path"
                >
                  {report.paths.map((t) => (
                    <option key={t.kind} value={t.kind}>
                      {KIND_LABEL[t.kind]} · {ns(t.delayNs)} ns
                    </option>
                  ))}
                </select>
                <span className="tm-legend">
                  <span className="tm-swatch logic" /> logic <span className="tm-swatch routing" /> wires
                </span>
              </label>
            )}
            {rows.length > 0 ? (
              <>
                <div className="tm-step tm-step-head" aria-hidden="true">
                  <span>#</span>
                  <span>Step</span>
                  <span />
                  <span className="tm-ns">Delay</span>
                  <span>Net</span>
                </div>
                <ol className="tm-steps" aria-label="Critical path steps">
                  {rows.map((r) => (
                    <li key={r.index}>
                      <button
                        type="button"
                        className="tm-step"
                        onClick={() => p.onStep(r)}
                        title={`${r.cell} (tile X${r.loc[0]} Y${r.loc[1]})${r.lines.length ? ` — line ${r.lines.join(', ')}` : ''}\nClick to show it on the chip`}
                      >
                        <span className="tm-n" title={`Cell ${r.cellNo} on the chip`}>
                          {r.cellNo}
                        </span>
                        <span className={`tm-type ${r.bar}`}>{STEP_LABEL[r.type]}</span>
                        <span className="tm-bar">
                          <span className={r.bar} style={{ width: `${Math.max(2, r.frac * 100)}%` }} />
                        </span>
                        <span className="tm-ns">
                          {ns(r.delayNs)}
                          <span className="tm-ns-u"> ns</span>
                        </span>
                        <code className="tm-net">{r.net ?? ''}</code>
                      </button>
                    </li>
                  ))}
                </ol>
              </>
            ) : (
              <div className="muted">
                {p.fpga.status === 'failed'
                  ? 'The design was not placed on the chip, so there is no real path. Gate depth (right) still works.'
                  : 'No FPGA path.'}
              </div>
            )}
          </div>
          <div className="tm-col tm-gates">
            {p.gates && p.gates.report.paths.length > 0 && (
              <label className="tm-pick">
                Gate path
                <select
                  value={p.gatePath?.kind}
                  onChange={(e) => p.onPickGateKind(e.target.value as PathKind)}
                  aria-label="Gate-level path"
                >
                  {p.gates.report.paths.map((g) => (
                    <option key={g.kind} value={g.kind}>
                      {KIND_LABEL[g.kind]} · {g.cells.length} gate{g.cells.length === 1 ? '' : 's'}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <p className="muted tm-note">
              Logic depth (gate levels) and routed delay measure different things. Gate depth counts gates
              (one unit each). The FPGA's numbers are nanoseconds estimated by nextpnr for this placement: one
              LUT holds several gates, and on an FPGA the wires cost about as much time as the logic, so the
              two need not agree. Fmax is set by the slowest register → register path; a design without one
              has no reported Fmax.
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
