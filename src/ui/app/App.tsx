import type { OnMount } from '@monaco-editor/react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { EXAMPLES } from '../../shared/examples.ts'
import { lutInitToVerilog } from '../../shared/ice40.ts'
import type { SvFrontend } from '../../shared/yosys.ts'
import type {
  BitId,
  DesignAnalysis,
  Logic,
  PlacedDesign,
  RenderEvent,
  Simulator,
  SynthError,
  Trace,
  TraceRecorder,
  YosysNetlist,
} from '../../shared/types.ts'
import { ChipView } from '../chip/index.ts'
import { FsmdView } from '../fsmd/index.ts'
import { CircuitView } from '../render/index.ts'
import { WaveformView } from '../wave/index.ts'
import {
  analyzeDesign,
  createTraceRecorder,
  createIce40Simulator,
  createSimulator,
  placeAndRoute,
  setPnrProgress,
  setSynthProgress,
  synthesize,
} from './engine.ts'
import { bitsToNumber, bitsToString, toggleBit } from './logic.ts'
import {
  decodeShareHash,
  encodeShareHash,
  exampleHash,
  type ShareFrontend,
  type ShareView,
} from './shareLink.ts'
import './App.css'

type MonacoEditor = Parameters<OnMount>[0]
type Monaco = Parameters<OnMount>[1]

const EditorPane = lazy(() => import('./EditorPane.tsx'))

interface Design {
  netlist: YosysNetlist
  top: string
  sim: Simulator
}

interface Chip {
  design: PlacedDesign
  sim: Simulator
}

/** Which frontend a successful flow used, and the preferred frontend's errors if it fell back. */
interface FlowInfo {
  frontend?: SvFrontend
  warnings: SynthError[]
}

type PnrState =
  | { status: 'idle' }
  | { status: 'running' }
  | ({ status: 'ok' } & FlowInfo)
  | { status: 'failed'; errors: SynthError[] }

type AnalysisState =
  | { status: 'idle' }
  | { status: 'running' }
  | ({ status: 'ok'; analysis: DesignAnalysis } & FlowInfo)
  | { status: 'failed'; errors: SynthError[] }

type ViewName = ShareView

/** What to synthesize with: the parser setting and (from a share link) an explicit top module. */
interface FlowRequest {
  frontend: ShareFrontend
  top?: string
}

const FRONTEND_KEY = 'fpga-visualizer.frontend'
const FRONTEND_LABEL: Record<ShareFrontend, string> = {
  auto: 'Auto',
  slang: 'SystemVerilog (slang)',
  verilog: 'Legacy (read_verilog)',
}
const USED_LABEL: Record<SvFrontend, string> = { slang: 'slang', verilog: 'read_verilog' }

function loadFrontend(): ShareFrontend {
  try {
    const v = localStorage.getItem(FRONTEND_KEY)
    if (v === 'auto' || v === 'slang' || v === 'verilog') return v
  } catch {
    // storage disabled
  }
  return 'auto'
}

function saveFrontend(f: ShareFrontend) {
  try {
    localStorage.setItem(FRONTEND_KEY, f)
  } catch {
    // storage disabled
  }
}

const info = (r: { frontend?: SvFrontend; warnings?: SynthError[] }): FlowInfo => ({
  frontend: r.frontend,
  warnings: r.warnings ?? [],
})

/** Replace the URL hash without triggering hashchange. */
function setUrlHash(hash: string) {
  history.replaceState(null, '', `${location.pathname}${location.search}${hash}`)
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  }
}

/** Everything the user does to the simulators; replayed on the iCE40 sim if it arrives late. */
type Action = { t: 'set'; port: string; value: Logic[] } | { t: 'step' } | { t: 'reset' }

interface Snapshot {
  values: ReadonlyMap<BitId, Logic>
  /** Values before the last clock step (only right after a step), for the FSM-D transition animation. */
  previousValues?: ReadonlyMap<BitId, Logic>
  iceValues: ReadonlyMap<BitId, Logic>
  ports: Record<string, Logic[]>
  cycle: number
  /** Output ports on which the iCE40 simulator disagrees with the gate-level one. */
  mismatch: string[]
}

const DEFAULT_EXAMPLE = 'counter4'
const DEFAULT_SOURCE = EXAMPLES.find((e) => e.name === DEFAULT_EXAMPLE)!.source
const EMPTY: Snapshot = { values: new Map(), iceValues: new Map(), ports: {}, cycle: 0, mismatch: [] }

function applyAction(sim: Simulator, a: Action) {
  if (a.t === 'set') sim.setInput(a.port, a.value)
  else if (a.t === 'step') sim.step()
  else sim.reset()
}

function outputMismatch(gate: Simulator, ice: Simulator): string[] {
  const g = gate.getOutputs()
  const i = ice.getOutputs()
  return Object.keys(g).filter((k) => JSON.stringify(g[k]) !== JSON.stringify(i[k]))
}

/** "Explode a LUT": the LUT function as a tiny module, through the normal gate-level synthesizer. */
const explodeLut = (init: string) => synthesize(lutInitToVerilog(init), 'lut4')

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function App() {
  const [exampleName, setExampleName] = useState(DEFAULT_EXAMPLE)
  const [fileName, setFileName] = useState<string | null>(null)
  const [source, setSource] = useState(DEFAULT_SOURCE)
  const [frontend, setFrontend] = useState<ShareFrontend>(loadFrontend)
  /** Top module requested by a share link (cleared when another design is loaded). */
  const [linkTop, setLinkTop] = useState<string | undefined>(undefined)
  const [synthInfo, setSynthInfo] = useState<FlowInfo>({ warnings: [] })
  const [notice, setNotice] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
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
  const [view, setView] = useState<ViewName>('gates')
  const [chip, setChip] = useState<Chip | null>(null)
  const [pnr, setPnr] = useState<PnrState>({ status: 'idle' })
  const [pnrDownloadPct, setPnrDownloadPct] = useState<number | null>(null)
  const [analysis, setAnalysis] = useState<AnalysisState>({ status: 'idle' })
  const [trace, setTrace] = useState<Trace | null>(null)
  /** Waveform cursor; null = follow the latest sample. */
  const [waveCursor, setWaveCursor] = useState<number | null>(null)
  const [waveOpen, setWaveOpen] = useState(true)
  const [waveHeight, setWaveHeight] = useState(220)

  const simRef = useRef<Simulator | null>(null)
  const iceRef = useRef<Simulator | null>(null)
  /** Actions since the gate sim was created, while the iCE40 sim isn't ready yet. */
  const pendingActions = useRef<Action[] | null>(null)
  const recRef = useRef<TraceRecorder | null>(null)
  const editorRef = useRef<MonacoEditor | null>(null)
  const [monaco, setMonaco] = useState<Monaco | null>(null)
  const requestId = useRef(0)

  /** Re-read both simulators. `sample` records a waveform sample; `stepped` keeps the old values. */
  const refresh = useCallback((opts: { sample?: boolean; stepped?: boolean } = {}) => {
    const sim = simRef.current
    if (!sim) return setSnap(EMPTY)
    const ice = iceRef.current
    const rec = recRef.current
    if (opts.sample && rec) {
      rec.sample()
      setTrace(rec.trace)
    }
    setSnap((s) => ({
      values: new Map(sim.getWireValues()),
      previousValues: opts.stepped ? s.values : undefined,
      iceValues: ice ? new Map(ice.getWireValues()) : new Map(),
      ports: sim.getPortValues(),
      cycle: sim.cycle,
      mismatch: ice ? outputMismatch(sim, ice) : [],
    }))
  }, [])

  /** Place & route after a successful synthesis; the iCE40 sim then catches up on any user actions. */
  const runPnr = useCallback(
    async (src: string, top: string, frontend: ShareFrontend, id: number) => {
      setPnr({ status: 'running' })
      try {
        const r = await placeAndRoute(src, top, { frontend })
        if (id !== requestId.current) return
        setLog((l) => `${l}\n\n===== iCE40 place & route =====\n${r.log}`)
        if (!r.ok) {
          setPnr({
            status: 'failed',
            errors: r.errors.length ? r.errors : [{ message: 'Place & route failed' }],
          })
          return
        }
        const ice = createIce40Simulator(r.design)
        for (const a of pendingActions.current ?? []) applyAction(ice, a)
        pendingActions.current = null
        iceRef.current = ice
        setChip({ design: r.design, sim: ice })
        setPnr({ status: 'ok', ...info(r) })
        refresh()
      } catch (e) {
        if (id === requestId.current) setPnr({ status: 'failed', errors: [{ message: errorMessage(e) }] })
      }
    },
    [refresh],
  )

  /** Word-level FSM-D analysis after a successful synthesis; failures only affect the FSM-D tab. */
  const runAnalysis = useCallback(async (src: string, top: string, frontend: ShareFrontend, id: number) => {
    setAnalysis({ status: 'running' })
    try {
      const r = await analyzeDesign(src, top, { frontend })
      if (id !== requestId.current) return
      setLog((l) => `${l}\n\n===== FSM-D analysis =====\n${r.log}`)
      if (r.ok) setAnalysis({ status: 'ok', analysis: r.analysis, ...info(r) })
      else
        setAnalysis({
          status: 'failed',
          errors: r.errors.length ? r.errors : [{ message: 'FSM-D analysis failed' }],
        })
    } catch (e) {
      if (id === requestId.current) setAnalysis({ status: 'failed', errors: [{ message: errorMessage(e) }] })
    }
  }, [])

  const runSynth = useCallback(
    async (src: string, req: FlowRequest) => {
      const id = ++requestId.current
      setBusy(true)
      setRunning(false)
      setPnr((p) => (p.status === 'failed' ? { status: 'idle' } : p))
      try {
        const r = await synthesize(src, req.top, { frontend: req.frontend })
        if (id !== requestId.current) return
        setLog(r.log)
        setSynthInfo(r.ok ? info(r) : { warnings: [] })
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
        iceRef.current = null
        try {
          recRef.current = createTraceRecorder(sim, r.netlist, r.top)
        } catch (e) {
          recRef.current = null
          setTrace(null)
          console.error('Trace recorder failed', e)
        }
        setWaveCursor(null)
        pendingActions.current = []
        setErrors([])
        setSelectedCell(null)
        setDesign({ netlist: r.netlist, top: r.top, sim })
        setChip(null)
        refresh({ sample: true })
        void runPnr(src, r.top, req.frontend, id)
        void runAnalysis(src, r.top, req.frontend, id)
      } catch (e) {
        if (id === requestId.current) setErrors([{ message: `Synthesis crashed: ${errorMessage(e)}` }])
      } finally {
        if (id === requestId.current) setBusy(false)
      }
    },
    [refresh, runPnr, runAnalysis],
  )

  const flow: FlowRequest = { frontend, top: linkTop }
  // Latest source/synth for the Ctrl+Enter editor command and the hash loader.
  const latest = useRef({ source, runSynth, flow })
  useEffect(() => {
    latest.current = { source, runSynth, flow }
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

  // First-time nextpnr chip-database download.
  useEffect(() => {
    let last = -1
    setPnrProgress((done, total) => {
      const pct = total > 0 ? Math.floor((100 * done) / total) : 0
      if (pct === last) return
      last = pct
      setPnrDownloadPct(pct >= 100 ? null : pct)
    })
    return () => setPnrProgress(undefined)
  }, [])

  // Load the design from the URL hash on startup and on hashchange (share links, SPEC Phase 5).
  useEffect(() => {
    let seq = 0
    const load = async () => {
      const my = ++seq
      const hash = location.hash
      const target = hash.length > 1 ? await decodeShareHash(hash) : null
      if (my !== seq) return
      const { flow } = latest.current
      const loadDefault = (msg: string | null) => {
        setNotice(msg)
        setExampleName(DEFAULT_EXAMPLE)
        setFileName(null)
        setLinkTop(undefined)
        setSource(DEFAULT_SOURCE)
        void latest.current.runSynth(DEFAULT_SOURCE, { frontend: flow.frontend })
      }
      if (hash.length <= 1) return loadDefault(null)
      const bad = "Couldn't read the link in the address bar, so the default example is shown instead."
      if (!target) return loadDefault(bad)
      if (target.kind === 'example') {
        const ex = EXAMPLES.find((e) => e.name === target.name)
        if (!ex)
          return loadDefault(`There is no example named "${target.name}"; showing the default example.`)
        setNotice(null)
        setExampleName(ex.name)
        setFileName(null)
        setLinkTop(undefined)
        setSource(ex.source)
        void latest.current.runSynth(ex.source, { frontend: flow.frontend })
        return
      }
      const ex = EXAMPLES.find((e) => e.source === target.src)
      const fe = target.frontend ?? flow.frontend
      setNotice(null)
      setExampleName(ex ? ex.name : '')
      setFileName(ex ? null : 'shared design')
      setLinkTop(target.top)
      setSource(target.src)
      if (target.view) setView(target.view)
      if (target.frontend) setFrontend(target.frontend)
      void latest.current.runSynth(target.src, { frontend: fe, top: target.top })
    }
    void load()
    window.addEventListener('hashchange', load)
    return () => window.removeEventListener('hashchange', load)
  }, [])

  /** Apply one action to both simulators (lockstep), then refresh the views. */
  const perform = useCallback(
    (a: Action) => {
      const sim = simRef.current
      if (!sim) return
      try {
        applyAction(sim, a)
        if (iceRef.current) applyAction(iceRef.current, a)
        else pendingActions.current?.push(a)
      } catch (e) {
        setErrors([{ message: errorMessage(e) }])
      }
      refresh({ sample: true, stepped: a.t === 'step' })
    },
    [refresh],
  )

  // Auto-run the clock.
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => perform({ t: 'step' }), 1000 / hz)
    return () => clearInterval(t)
  }, [running, hz, perform])

  const allErrors = useMemo(
    () => [
      ...errors,
      ...(pnr.status === 'failed' ? pnr.errors.map((e) => ({ ...e, message: `[P&R] ${e.message}` })) : []),
      ...(analysis.status === 'failed'
        ? analysis.errors.map((e) => ({ ...e, message: `[FSM-D] ${e.message}` }))
        : []),
    ],
    [errors, pnr, analysis],
  )

  /** Fallback notes (e.g. slang's errors when read_verilog was used instead). */
  const allWarnings = useMemo(
    () => [
      ...synthInfo.warnings,
      ...(pnr.status === 'ok' ? pnr.warnings.map((e) => ({ ...e, message: `[P&R] ${e.message}` })) : []),
      ...(analysis.status === 'ok'
        ? analysis.warnings.map((e) => ({ ...e, message: `[FSM-D] ${e.message}` }))
        : []),
    ],
    [synthInfo, pnr, analysis],
  )

  // Error markers in the editor.
  useEffect(() => {
    const model = editorRef.current?.getModel()
    if (!model || !monaco) return
    const lines = model.getLineCount()
    monaco.editor.setModelMarkers(
      model,
      'synth',
      [
        ...allErrors.map((e) => ({ e, severity: monaco.MarkerSeverity.Error })),
        ...allWarnings.map((e) => ({ e, severity: monaco.MarkerSeverity.Warning })),
      ]
        .filter(({ e }) => e.line !== undefined)
        .map(({ e, severity }) => {
          const line = Math.min(Math.max(1, e.line!), lines)
          return {
            startLineNumber: line,
            endLineNumber: line,
            startColumn: 1,
            endColumn: model.getLineMaxColumn(line),
            message: e.message,
            severity,
          }
        }),
    )
  }, [allErrors, allWarnings, monaco])

  const onEditorMount: OnMount = (editor, m) => {
    editorRef.current = editor
    setMonaco(m)
    editor.addCommand(m.KeyMod.CtrlCmd | m.KeyCode.Enter, () => {
      void latest.current.runSynth(editor.getValue(), latest.current.flow)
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
    setLinkTop(undefined)
    setNotice(null)
    void runSynth(src, { frontend })
  }

  const onPickExample = (name: string) => {
    const ex = EXAMPLES.find((e) => e.name === name)
    if (!ex) return
    setExampleName(name)
    setFileName(null)
    setUrlHash(exampleHash(name))
    loadSource(ex.source)
  }

  const onUpload = async (file: File | undefined) => {
    if (!file) return
    const text = await file.text()
    setExampleName('')
    setFileName(file.name)
    setUrlHash('')
    loadSource(text)
  }

  const onPickFrontend = (f: ShareFrontend) => {
    setFrontend(f)
    saveFrontend(f)
    void runSynth(source, { frontend: f, top: linkTop })
  }

  /** Copy a link to the current design (example link if it's an unmodified example in its defaults). */
  const copyLink = async () => {
    const ex = EXAMPLES.find((e) => e.name === exampleName)
    const plain = ex && ex.source === source && view === 'gates' && frontend === 'auto' && !linkTop
    const hash = plain
      ? exampleHash(ex.name)
      : await encodeShareHash({ src: source, top: linkTop, view, frontend })
    setUrlHash(hash)
    if (await copyText(location.href)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } else setNotice('Copying failed — the link is in the address bar.')
  }

  const toggleInput = (port: string, bit: number) => {
    const cur = simRef.current?.getPortValues()[port]
    if (cur) perform({ t: 'set', port, value: toggleBit(cur, bit) })
  }

  const onCircuitEvent = (e: RenderEvent) => {
    if (e.type === 'toggleInput') toggleInput(e.port, e.bit)
    else setSelectedCell(e.cell)
  }

  const onChipEvent = (e: RenderEvent) => {
    if (e.type === 'toggleInput') toggleInput(e.port, e.bit)
  }

  const exportVcd = () => {
    const rec = recRef.current
    if (!rec || !design) return
    const url = URL.createObjectURL(new Blob([rec.toVcd()], { type: 'text/plain' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `${design.top}.vcd`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  /** Drag the waveform panel's top edge to resize it. */
  const startWaveResize = (e: React.PointerEvent) => {
    const y0 = e.clientY
    const h0 = waveHeight
    const move = (ev: PointerEvent) =>
      setWaveHeight(Math.max(90, Math.min(window.innerHeight - 200, h0 + y0 - ev.clientY)))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const sim = design?.sim ?? null

  /** "Parsed by" badge: the gate synthesis frontend; the tooltip lists every flow. */
  const usedBadge = (() => {
    if (!design) return null
    const flows: [string, FlowInfo | null][] = [
      ['Gates', synthInfo],
      ['FPGA', pnr.status === 'ok' ? pnr : null],
      ['FSM-D', analysis.status === 'ok' ? analysis : null],
    ]
    const lines = flows
      .filter(([, f]) => f?.frontend)
      .map(([n, f]) => `${n}: ${USED_LABEL[f!.frontend!]}${f!.warnings.length ? ' (fallback)' : ''}`)
    const fallback = flows.some(([, f]) => f && f.warnings.length > 0)
    const fe = synthInfo.frontend
    if (!fe) return null // latest synthesis failed: the diagram is stale, don't claim it parsed
    return {
      text: USED_LABEL[fe],
      fallback,
      title: `Parsed by\n${lines.join('\n')}${fallback ? '\nThe preferred parser failed; see the warnings.' : ''}`,
    }
  })()
  const fsms = analysis.status === 'ok' ? analysis.analysis.fsms : undefined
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
          onClick={() => void runSynth(source, flow)}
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
        <select
          className="parser"
          value={frontend}
          onChange={(e) => onPickFrontend(e.target.value as ShareFrontend)}
          aria-label="Parser"
          title="SystemVerilog parser (Yosys frontend)"
        >
          {(Object.keys(FRONTEND_LABEL) as ShareFrontend[]).map((f) => (
            <option key={f} value={f}>
              Parser: {FRONTEND_LABEL[f]}
            </option>
          ))}
        </select>
        {usedBadge && (
          <span className={`fe-badge${usedBadge.fallback ? ' fallback' : ''}`} title={usedBadge.title}>
            {usedBadge.text}
          </span>
        )}
        <button
          type="button"
          className="btn"
          onClick={() => void copyLink()}
          title="Copy a link to this design"
        >
          {copied ? 'Copied ✓' : 'Copy link'}
        </button>
        <span className="sep" />
        <div className="seg" role="tablist" aria-label="View">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'gates'}
            className={view === 'gates' ? 'on' : ''}
            onClick={() => setView('gates')}
          >
            Gates
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'fpga'}
            className={view === 'fpga' ? 'on' : ''}
            onClick={() => setView('fpga')}
            title={pnr.status === 'failed' ? 'Place & route failed' : 'Design placed on an iCE40-HX1K'}
          >
            FPGA
            {pnr.status === 'running' && <span className="spinner" />}
            {pnr.status === 'failed' && <span className="warn">!</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'fsmd'}
            className={view === 'fsmd' ? 'on' : ''}
            onClick={() => setView('fsmd')}
            title={
              analysis.status === 'failed'
                ? 'FSM-D analysis failed'
                : 'Controller (state machine) + datapath view'
            }
          >
            FSM-D
            {analysis.status === 'running' && <span className="spinner" />}
            {analysis.status === 'failed' && <span className="warn">!</span>}
          </button>
        </div>
        <span className="sep" />
        <button
          type="button"
          className="btn"
          disabled={!sim || running}
          onClick={() => perform({ t: 'step' })}
        >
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
            perform({ t: 'reset' })
          }}
        >
          Reset
        </button>
        <span className="cycle">
          cycle <b>{snap.cycle}</b>
        </span>
      </header>

      {notice && (
        <div className="notice" role="status">
          {notice}
          <button type="button" className="link" onClick={() => setNotice(null)} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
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
          <div className={`errors${allErrors.length ? ' has-errors' : ''}`}>
            <div className="errors-head">
              {allErrors.length ? `${allErrors.length} error${allErrors.length > 1 ? 's' : ''}` : 'No errors'}
              {allWarnings.length > 0 && (
                <span className="warn-count">
                  {' '}
                  · {allWarnings.length} warning{allWarnings.length > 1 ? 's' : ''}
                </span>
              )}
              {isModified && <span className="muted"> · modified</span>}
              <button type="button" className="link" onClick={() => setShowLog((s) => !s)}>
                {showLog ? 'hide log' : 'show log'}
              </button>
            </div>
            <ul>
              {allErrors.map((e, i) => (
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
              {allWarnings.map((e, i) => (
                <li key={`w${i}`} className="warning">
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
          <div className={`circuit${view === 'gates' ? '' : ' view-hidden'}`}>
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
          <div className={`circuit${view === 'fpga' ? '' : ' view-hidden'}`}>
            {chip ? (
              <ChipView
                design={chip.design}
                values={snap.iceValues}
                onEvent={onChipEvent}
                explodeLut={explodeLut}
              />
            ) : (
              <div className="placeholder">
                {pnr.status === 'running' ? (
                  pnrDownloadPct !== null ? (
                    <div className="download">
                      <div>Downloading the iCE40-HX1K chip database (one time)… {pnrDownloadPct}%</div>
                      <div className="download-bar">
                        <div style={{ width: `${pnrDownloadPct}%` }} />
                      </div>
                    </div>
                  ) : (
                    <span>
                      <span className="spinner" /> Placing &amp; routing on the iCE40-HX1K…
                    </span>
                  )
                ) : pnr.status === 'failed' ? (
                  <div className="pnr-failed">
                    <b>Place &amp; route failed.</b>
                    <div>The gate view still works. Details are in the error panel ([P&amp;R]).</div>
                  </div>
                ) : busy ? (
                  'Synthesizing…'
                ) : (
                  'Synthesize a design to place it on the FPGA.'
                )}
              </div>
            )}
          </div>
          <div className={`circuit${view === 'fsmd' ? '' : ' view-hidden'}`}>
            {design && analysis.status === 'ok' ? (
              <FsmdView
                analysis={analysis.analysis}
                netlist={design.netlist}
                top={design.top}
                values={snap.values}
                previousValues={snap.previousValues}
                onEvent={onCircuitEvent}
              />
            ) : (
              <div className="placeholder">
                {analysis.status === 'running' ? (
                  <span>
                    <span className="spinner" /> Analyzing the design (state machines + datapath)…
                  </span>
                ) : analysis.status === 'failed' ? (
                  <div className="pnr-failed">
                    <b>FSM-D analysis failed.</b>
                    <div>The other views still work. Details are in the error panel ([FSM-D]).</div>
                  </div>
                ) : busy ? (
                  'Synthesizing…'
                ) : (
                  'Synthesize a design to see its controller and datapath.'
                )}
              </div>
            )}
          </div>
          {trace && (
            <div className={`wave-panel${waveOpen ? '' : ' closed'}`}>
              {waveOpen && (
                <div className="wave-resize" onPointerDown={startWaveResize} title="Drag to resize" />
              )}
              <div className="wave-head">
                <button type="button" className="link" onClick={() => setWaveOpen((o) => !o)}>
                  {waveOpen ? '▾' : '▸'} Waveform
                </button>
                {!waveOpen && (
                  <span className="muted">
                    {trace.samples.length} sample{trace.samples.length === 1 ? '' : 's'} ·{' '}
                    {trace.signals.length} signals
                  </span>
                )}
              </div>
              {waveOpen && (
                <div className="wave-body" style={{ height: waveHeight }}>
                  <WaveformView
                    trace={trace}
                    fsms={fsms}
                    cursor={waveCursor ?? Math.max(0, trace.samples.length - 1)}
                    onCursorChange={(i) => setWaveCursor(i >= trace.samples.length - 1 ? null : i)}
                    onExportVcd={exportVcd}
                  />
                </div>
              )}
            </div>
          )}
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
            {snap.mismatch.length > 0 && (
              <div
                className="io-group mismatch"
                title="The iCE40 simulator disagrees with the gate-level simulator"
              >
                ⚠ FPGA sim differs on {snap.mismatch.join(', ')}
              </div>
            )}
            {selectedInfo && view === 'gates' && (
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
