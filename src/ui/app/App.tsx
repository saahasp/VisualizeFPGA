import type { OnMount } from '@monaco-editor/react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { EXAMPLES } from '../../shared/examples.ts'
import type { BitId, Logic, RenderEvent, Simulator, SynthError, YosysNetlist } from '../../shared/types.ts'
import { CircuitView } from '../render/index.ts'
import { createSimulator, setSynthProgress, synthesize } from './engine.ts'
import { bitsToNumber, bitsToString, toggleBit } from './logic.ts'
import './App.css'

type MonacoEditor = Parameters<OnMount>[0]
type Monaco = Parameters<OnMount>[1]

const EditorPane = lazy(() => import('./EditorPane.tsx'))

interface Design {
  netlist: YosysNetlist
  top: string
  sim: Simulator
}

interface Snapshot {
  values: ReadonlyMap<BitId, Logic>
  ports: Record<string, Logic[]>
  cycle: number
}

const DEFAULT_EXAMPLE = 'counter4'
const EMPTY: Snapshot = { values: new Map(), ports: {}, cycle: 0 }

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function App() {
  const [exampleName, setExampleName] = useState(DEFAULT_EXAMPLE)
  const [fileName, setFileName] = useState<string | null>(null)
  const [source, setSource] = useState(() => EXAMPLES.find((e) => e.name === DEFAULT_EXAMPLE)!.source)
  const [busy, setBusy] = useState(false)
  /** First-time Yosys download progress, 0–100; null when not downloading. */
  const [downloadPct, setDownloadPct] = useState<number | null>(null)
  const [errors, setErrors] = useState<SynthError[]>([])
  const [log, setLog] = useState('')
  const [showLog, setShowLog] = useState(false)
  const [design, setDesign] = useState<Design | null>(null)
  const [snap, setSnap] = useState<Snapshot>(EMPTY)
  const [running, setRunning] = useState(false)
  const [hz, setHz] = useState(4)
  const [selectedCell, setSelectedCell] = useState<string | null>(null)

  const simRef = useRef<Simulator | null>(null)
  const editorRef = useRef<MonacoEditor | null>(null)
  const [monaco, setMonaco] = useState<Monaco | null>(null)
  const requestId = useRef(0)

  const refresh = useCallback(() => {
    const sim = simRef.current
    if (!sim) return setSnap(EMPTY)
    setSnap({ values: new Map(sim.getWireValues()), ports: sim.getPortValues(), cycle: sim.cycle })
  }, [])

  const runSynth = useCallback(
    async (src: string) => {
      const id = ++requestId.current
      setBusy(true)
      setRunning(false)
      try {
        const r = await synthesize(src)
        if (id !== requestId.current) return
        setLog(r.log)
        if (!r.ok) {
          setErrors(r.errors.length ? r.errors : [{ message: 'Synthesis failed (no error message)' }])
          return
        }
        let sim: Simulator
        try {
          sim = createSimulator(r.netlist, r.top)
        } catch (e) {
          setErrors([{ message: `Simulator: ${errorMessage(e)}` }])
          return
        }
        simRef.current = sim
        setErrors([])
        setSelectedCell(null)
        setDesign({ netlist: r.netlist, top: r.top, sim })
        refresh()
      } catch (e) {
        if (id === requestId.current) setErrors([{ message: `Synthesis crashed: ${errorMessage(e)}` }])
      } finally {
        if (id === requestId.current) setBusy(false)
      }
    },
    [refresh],
  )

  // Latest source/synth for the Ctrl+Enter editor command.
  const latest = useRef({ source, runSynth })
  useEffect(() => {
    latest.current = { source, runSynth }
  })

  // Show the one-time ~85 MB Yosys download (cached by the browser afterwards).
  useEffect(() => {
    let last = -1
    setSynthProgress((done, total) => {
      const pct = total > 0 ? Math.floor((100 * done) / total) : 0
      if (pct === last) return
      last = pct
      setDownloadPct(pct >= 100 ? null : pct)
    })
    return () => setSynthProgress(undefined)
  }, [])

  // Synthesize the default example on startup.
  useEffect(() => {
    void latest.current.runSynth(latest.current.source)
  }, [])

  // Auto-run the clock.
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => {
      simRef.current?.step()
      refresh()
    }, 1000 / hz)
    return () => clearInterval(t)
  }, [running, hz, refresh])

  // Error markers in the editor.
  useEffect(() => {
    const model = editorRef.current?.getModel()
    if (!model || !monaco) return
    const lines = model.getLineCount()
    monaco.editor.setModelMarkers(
      model,
      'synth',
      errors
        .filter((e) => e.line !== undefined)
        .map((e) => {
          const line = Math.min(Math.max(1, e.line!), lines)
          return {
            startLineNumber: line,
            endLineNumber: line,
            startColumn: 1,
            endColumn: model.getLineMaxColumn(line),
            message: e.message,
            severity: monaco.MarkerSeverity.Error,
          }
        }),
    )
  }, [errors, monaco])

  const onEditorMount: OnMount = (editor, m) => {
    editorRef.current = editor
    setMonaco(m)
    editor.addCommand(m.KeyMod.CtrlCmd | m.KeyCode.Enter, () => {
      void latest.current.runSynth(editor.getValue())
    })
  }

  const jumpTo = (line: number) => {
    const ed = editorRef.current
    if (!ed) return
    ed.revealLineInCenter(line)
    ed.setPosition({ lineNumber: line, column: 1 })
    ed.focus()
  }

  const loadSource = (src: string) => {
    setSource(src)
    void runSynth(src)
  }

  const onPickExample = (name: string) => {
    const ex = EXAMPLES.find((e) => e.name === name)
    if (!ex) return
    setExampleName(name)
    setFileName(null)
    loadSource(ex.source)
  }

  const onUpload = async (file: File | undefined) => {
    if (!file) return
    const text = await file.text()
    setExampleName('')
    setFileName(file.name)
    loadSource(text)
  }

  const act = (fn: (sim: Simulator) => void) => {
    const sim = simRef.current
    if (!sim) return
    try {
      fn(sim)
    } catch (e) {
      setErrors([{ message: errorMessage(e) }])
    }
    refresh()
  }

  const toggleInput = (port: string, bit: number) =>
    act((sim) => {
      const cur = sim.getPortValues()[port] ?? []
      sim.setInput(port, toggleBit(cur, bit))
    })

  const onCircuitEvent = (e: RenderEvent) => {
    if (e.type === 'toggleInput') toggleInput(e.port, e.bit)
    else setSelectedCell(e.cell)
  }

  const sim = design?.sim ?? null
  const hasClock = !!sim?.ports.some((p) => p.isClock)
  const inputs = sim?.ports.filter((p) => p.direction !== 'output') ?? []
  const outputs = sim?.ports.filter((p) => p.direction === 'output') ?? []

  const selectedInfo = useMemo(() => {
    if (!design || !selectedCell) return null
    const cell = design.netlist.modules[design.top]?.cells[selectedCell]
    if (!cell) return null
    const pins = Object.entries(cell.connections).map(([pin, bits]) => {
      const b = bits[0]
      const v: Logic =
        typeof b === 'number' ? (snap.values.get(b) ?? 'x') : b === '1' ? 1 : b === '0' ? 0 : 'x'
      return `${pin}=${v}`
    })
    return `${cell.type.replace(/^\$_|_$/g, '')}  ${cell.hide_name ? '' : selectedCell + '  '}${pins.join(' ')}`
  }, [design, selectedCell, snap.values])

  const isModified = exampleName !== '' && EXAMPLES.find((e) => e.name === exampleName)?.source !== source

  return (
    <div className="app">
      <header className="toolbar">
        <span className="brand">FPGA Visualizer</span>
        <select
          value={exampleName}
          onChange={(e) => onPickExample(e.target.value)}
          aria-label="Example design"
        >
          {exampleName === '' && <option value="">{fileName ?? 'custom'}</option>}
          {EXAMPLES.map((e) => (
            <option key={e.name} value={e.name}>
              {e.name}
            </option>
          ))}
        </select>
        <label className="btn">
          Upload…
          <input
            type="file"
            accept=".sv,.v,.svh,.vh"
            hidden
            onChange={(e) => {
              void onUpload(e.target.files?.[0])
              e.target.value = ''
            }}
          />
        </label>
        <button
          type="button"
          className="btn primary"
          disabled={busy}
          onClick={() => void runSynth(source)}
          title="Synthesize (Ctrl/Cmd+Enter)"
        >
          {busy ? (
            <>
              <span className="spinner" />{' '}
              {downloadPct !== null ? `Loading Yosys ${downloadPct}%` : 'Synthesizing…'}
            </>
          ) : (
            'Synthesize'
          )}
        </button>
        <span className="sep" />
        <button type="button" className="btn" disabled={!sim || running} onClick={() => act((s) => s.step())}>
          Step
        </button>
        {running ? (
          <button type="button" className="btn" onClick={() => setRunning(false)}>
            Pause
          </button>
        ) : (
          <button type="button" className="btn" disabled={!sim || !hasClock} onClick={() => setRunning(true)}>
            Run
          </button>
        )}
        <label className="speed" title="Clock speed while running">
          <input type="range" min={1} max={30} value={hz} onChange={(e) => setHz(Number(e.target.value))} />
          {hz} Hz
        </label>
        <button
          type="button"
          className="btn"
          disabled={!sim}
          onClick={() => {
            setRunning(false)
            act((s) => s.reset())
          }}
        >
          Reset
        </button>
        <span className="cycle">
          cycle <b>{snap.cycle}</b>
        </span>
      </header>

      <div className="main">
        <section className="left">
          <div className="editor">
            <Suspense fallback={<div className="placeholder">Loading editor…</div>}>
              <EditorPane
                language="systemverilog"
                theme="vs-dark"
                value={source}
                onChange={(v) => setSource(v ?? '')}
                onMount={onEditorMount}
                options={{ minimap: { enabled: false }, fontSize: 13, scrollBeyondLastLine: false }}
              />
            </Suspense>
          </div>
          <div className={`errors${errors.length ? ' has-errors' : ''}`}>
            <div className="errors-head">
              {errors.length ? `${errors.length} error${errors.length > 1 ? 's' : ''}` : 'No errors'}
              {isModified && <span className="muted"> · modified</span>}
              <button type="button" className="link" onClick={() => setShowLog((s) => !s)}>
                {showLog ? 'hide log' : 'show log'}
              </button>
            </div>
            <ul>
              {errors.map((e, i) => (
                <li key={i}>
                  {e.line !== undefined ? (
                    <button type="button" className="err-line" onClick={() => jumpTo(e.line!)}>
                      line {e.line}
                    </button>
                  ) : (
                    <span className="err-line nolink">—</span>
                  )}
                  <span>{e.message}</span>
                </li>
              ))}
            </ul>
            {showLog && <pre className="log">{log || '(no log yet)'}</pre>}
          </div>
        </section>

        <section className="right">
          <div className="circuit">
            {design ? (
              <CircuitView
                netlist={design.netlist}
                top={design.top}
                values={snap.values}
                onEvent={onCircuitEvent}
              />
            ) : (
              <div className="placeholder">
                {downloadPct !== null ? (
                  <div className="download">
                    <div>Downloading Yosys synthesizer (one time, ~85 MB)… {downloadPct}%</div>
                    <div className="download-bar">
                      <div style={{ width: `${downloadPct}%` }} />
                    </div>
                  </div>
                ) : busy ? (
                  'Synthesizing…'
                ) : (
                  'Synthesize a design to see its circuit.'
                )}
              </div>
            )}
          </div>
          <div className="io">
            <div className="io-group">
              <span className="io-title">Inputs</span>
              {inputs.map((p) => {
                const bits = snap.ports[p.name] ?? []
                return (
                  <span key={p.name} className="io-port">
                    <span className="io-name">
                      {p.name}
                      {p.isClock && <span className="badge">clock</span>}
                    </span>
                    {bits
                      .map((b, i) => (
                        <button
                          type="button"
                          key={i}
                          className={`bit v${b}`}
                          title={`Toggle ${p.name}${p.width > 1 ? `[${i}]` : ''}`}
                          onClick={() => toggleInput(p.name, i)}
                        >
                          {b}
                        </button>
                      ))
                      .reverse()}
                  </span>
                )
              })}
            </div>
            <div className="io-group">
              <span className="io-title">Outputs</span>
              {outputs.map((p) => {
                const bits = snap.ports[p.name] ?? []
                const n = bitsToNumber(bits)
                return (
                  <span key={p.name} className="io-port">
                    <span className="io-name">{p.name}</span>
                    <code className="io-val">
                      {p.width > 1 ? `${p.width}'b` : ''}
                      {bitsToString(bits)}
                    </code>
                    {p.width > 1 && <span className="muted">= {n ?? 'x'}</span>}
                  </span>
                )
              })}
            </div>
            {selectedInfo && (
              <div className="io-group">
                <span className="io-title">Selected</span>
                <code>{selectedInfo}</code>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
