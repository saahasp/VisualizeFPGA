import type { OnMount } from '@monaco-editor/react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { EXAMPLES } from '../../shared/examples.ts'
import { lutInitToVerilog } from '../../shared/ice40.ts'
import type { SvFrontend } from '../../shared/yosys.ts'
import type {
  AnalysisResult,
  BitId,
  DesignAnalysis,
  EngineTool,
  HierarchyNode,
  Logic,
  PathKind,
  PlacedDesign,
  PnrResult,
  RenderEvent,
  Simulator,
  SynthError,
  TbCheck,
  TbError,
  TestbenchResult,
  Trace,
  YosysNetlist,
} from '../../shared/types.ts'
import { ChipView } from '../chip/index.ts'
import { FsmdView } from '../fsmd/index.ts'
import { CircuitView } from '../render/index.ts'
import { WaveformView, type WaveMarker } from '../wave/index.ts'
import { AboutSimulator } from './AboutSimulator.tsx'
import {
  analyzeDesign,
  analyzeGateDepth,
  createTraceRecorder,
  createIce40Simulator,
  createSimulator,
  hasPreload,
  hasTestbenchRunner,
  parseTestbench,
  placeAndRoute,
  preload,
  startTestbench,
  setPnrProgress,
  setSynthProgress,
  synthesize,
} from './engine.ts'
import { planFlows, type FlowRequest } from './flows.ts'
import { bitsToNumber, bitsToString, toggleBit } from './logic.ts'
import {
  defaultTestbench,
  describeCheck,
  describeMismatch,
  fpgaStatus,
  gateStatus,
  lineStatus,
  STARTER_TESTBENCH,
} from './testbench.ts'
import { MAX_SAMPLES, Timeline, type Action, type TbOutcome, type TbProgress } from './timeline.ts'
import { cellLines, instanceLines, pickHierarchy, validCollapsed } from './sourceLink.ts'
import { loadExampleLayout } from '../render/exampleLayouts.ts'
import { findInstance, instanceTitle } from '../render/hierarchy.ts'
import { seedLayout } from '../render/layout.ts'
import {
  decodeShareHash,
  encodeShareHash,
  exampleHash,
  type ShareFrontend,
  type ShareView,
} from './shareLink.ts'
import { TimingPanel, type TimingFpgaState } from './TimingPanel.tsx'
import { AdvancedMenu } from './AdvancedMenu.tsx'
import { useFocusMode } from './focusMode.ts'
import { dismissTryThis, isTryThisDismissed } from './tryThis.ts'
import { TryThisCard } from './TryThisCard.tsx'
import {
  chipHighlight,
  gateHighlight,
  pickFpgaPath,
  pickGatePath,
  pnrFailureReason,
  type StepRow,
} from './timingView.ts'
import './App.css'

type MonacoEditor = Parameters<OnMount>[0]
type Monaco = Parameters<OnMount>[1]

const EditorPane = lazy(() => import('./EditorPane.tsx'))

interface Design {
  netlist: YosysNetlist
  top: string
  sim: Simulator
  /** The source this netlist was synthesized from (source links are only valid while it's unchanged). */
  source: string
  /** Normalized module tree (flat designs: top node only). */
  hierarchy: HierarchyNode
}

interface Chip {
  design: PlacedDesign
  /** null when the design has cells the iCE40 simulator can't model (design.unsimulated). */
  sim: Simulator | null
}

/** Which frontend a successful flow used, and the preferred frontend's errors if it fell back. */
interface FlowInfo {
  frontend?: SvFrontend
  warnings: SynthError[]
  /** Shown from bundled example results (Phase 7), no tool ran. */
  precomputed?: boolean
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

/** Download state of an engine tool, for the status indicator (Phase 7). */
type ToolStatus =
  { state: 'idle' } | { state: 'downloading'; pct: number } | { state: 'ready' } | { state: 'failed' }

const TOOL_LABEL: Record<EngineTool, string> = { yosys: 'Synthesizer', nextpnr: 'FPGA tools' }
const TOOL_SIZE: Record<EngineTool, string> = { yosys: '~18 MB', nextpnr: '~6 MB' }

/** Run `fn` when the browser is idle (after the first paint). */
function whenIdle(fn: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const h = requestIdleCallback(fn, { timeout: 3000 })
    return () => cancelIdleCallback(h)
  }
  const t = setTimeout(fn, 300)
  return () => clearTimeout(t)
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

const info = (r: { frontend?: SvFrontend; warnings?: SynthError[]; precomputed?: boolean }): FlowInfo => ({
  frontend: r.frontend,
  warnings: r.warnings ?? [],
  precomputed: r.precomputed,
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
const TB_LANGUAGE = 'fpga-testbench' // registered in monacoSetup.ts
type EditorTab = 'source' | 'tb'

/**
 * Latest testbench run: gate and iCE40 results (src/ui/app/timeline.ts). `stale`: the trace no longer
 * holds its samples (changed afterwards).
 */
interface TbRun {
  outcome: TbOutcome
  stale: boolean
}
/** "12,345 / 100,001 cycles" for the run in progress (plus the iCE40 replay when it lags behind). */
function tbProgressText(p: TbProgress | null): string {
  if (!p || !p.totalCycles) return 'running…'
  const n = (x: number) => x.toLocaleString('en-US')
  const ice = p.iceCycles !== null && p.iceCycles < p.cycles ? ` (FPGA ${n(p.iceCycles)})` : ''
  return `${n(p.cycles)} / ${n(p.totalCycles)} cycles${ice}`
}

/** Trace index of a check's moment, or null when it is gone (trace changed, or pushed out of the history). */
function checkSampleIndex(c: TbCheck, run: TbRun | null, base: number, trace: Trace | null): number | null {
  if (!run || run.stale || !trace) return null
  const i = c.sample + run.outcome.base - base
  return i >= 0 && i < trace.samples.length ? i : null
}

const EMPTY: Snapshot = { values: new Map(), iceValues: new Map(), ports: {}, cycle: 0, mismatch: [] }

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
  /** Selected instance box in the gate view. */
  const [selectedInst, setSelectedInst] = useState<string | null>(null)
  /** Collapsed instance paths in the gate view. */
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  /** Editor line the user clicked/moved to: its gates are highlighted in the gate view. */
  const [cursorLine, setCursorLine] = useState<number | null>(null)
  const [view, setView] = useState<ViewName>('gates')
  const [chip, setChip] = useState<Chip | null>(null)
  const [pnr, setPnr] = useState<PnrState>({ status: 'idle' })
  const [pnrDownloadPct, setPnrDownloadPct] = useState<number | null>(null)
  const [analysis, setAnalysis] = useState<AnalysisState>({ status: 'idle' })
  const [trace, setTrace] = useState<Trace | null>(null)
  /** Id of trace sample 0 (Timeline.firstSampleId), to place a run's checks after old samples dropped out. */
  const [sampleBase, setSampleBase] = useState(0)
  /** Time travel: the sample being viewed; null = live (follow the latest sample). */
  const [viewing, setViewing] = useState<number | null>(null)
  /** "Continued from cycle N…" after acting while viewing the past. */
  const [travelNote, setTravelNote] = useState<string | null>(null)
  const [editorTab, setEditorTab] = useState<EditorTab>('source')
  const [tbText, setTbText] = useState(() => defaultTestbench(DEFAULT_SOURCE))
  const [tbRun, setTbRun] = useState<TbRun | null>(null)
  /** Testbench line of the result the user clicked (highlighted in the testbench editor). */
  const [tbActiveLine, setTbActiveLine] = useState<number | null>(null)
  const [tbRunning, setTbRunning] = useState(false)
  /** Progress of the run in progress, and how to cancel it. */
  const [tbProgress, setTbProgress] = useState<TbProgress | null>(null)
  const tbAbort = useRef<AbortController | null>(null)
  const [waveOpen, setWaveOpen] = useState(true)
  const [focusMode, toggleFocusMode] = useFocusMode()
  const [tryThisDismissed, setTryThisDismissed] = useState(isTryThisDismissed)
  const [waveHeight, setWaveHeight] = useState(220)
  /** Phase 10: critical path toggle, the picked path kinds (null = the critical/deepest), chip focus. */
  const [timing, setTiming] = useState<{ show: boolean; fpga: PathKind | null; gate: PathKind | null }>({
    show: false,
    fpga: null,
    gate: null,
  })
  const [chipFocus, setChipFocus] = useState<{ cell: string; loc: [number, number]; seq: number } | null>(
    null,
  )

  const [tools, setTools] = useState<Record<EngineTool, ToolStatus>>({
    yosys: { state: 'idle' },
    nextpnr: { state: 'idle' },
  })
  const markReady = useCallback(
    (t: EngineTool) => setTools((s) => (s[t].state === 'ready' ? s : { ...s, [t]: { state: 'ready' } })),
    [],
  )
  /** Download progress from the engine (real runs and preloads report to the same callbacks). */
  const toolProgress = useCallback((t: EngineTool, pct: number) => {
    setTools((s) => (s[t].state === 'ready' ? s : { ...s, [t]: { state: 'downloading', pct } }))
  }, [])

  /** Both simulators, the waveform recorder and time travel (src/ui/app/timeline.ts). */
  const tlRef = useRef<Timeline | null>(null)
  const editorRef = useRef<MonacoEditor | null>(null)
  const tbEditorRef = useRef<MonacoEditor | null>(null)
  const tbDecorations = useRef<ReturnType<MonacoEditor['createDecorationsCollection']> | null>(null)
  const [tbEditorReady, setTbEditorReady] = useState(false)
  const [monaco, setMonaco] = useState<Monaco | null>(null)
  const requestId = useRef(0)
  /** Collapsed paths to apply to the next synthesized design (from a link, or [] for a new design). */
  const pendingCollapsed = useRef<string[] | null>(null)
  const decorations = useRef<ReturnType<MonacoEditor['createDecorationsCollection']> | null>(null)
  const timingDecorations = useRef<ReturnType<MonacoEditor['createDecorationsCollection']> | null>(null)

  /** Re-read both simulators and the trace. `stepped` keeps the old values (FSM-D transition animation). */
  const refresh = useCallback((opts: { stepped?: boolean } = {}) => {
    const tl = tlRef.current
    if (!tl) return setSnap(EMPTY)
    const sim = tl.sim
    const ice = tl.ice
    setTrace(tl.trace)
    setSampleBase(tl.firstSampleId)
    setViewing(tl.viewing)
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
    async (src: string, top: string, frontend: ShareFrontend, id: number, pre?: PnrResult) => {
      setPnr({ status: 'running' })
      try {
        const r = pre ?? (await placeAndRoute(src, top, { frontend }))
        if (id !== requestId.current) return
        if (!pre) markReady('nextpnr')
        setLog((l) => `${l}\n\n===== iCE40 place & route =====\n${r.log}`)
        if (!r.ok) {
          setPnr({
            status: 'failed',
            errors: r.errors.length ? r.errors : [{ message: 'Place & route failed' }],
          })
          return
        }
        // Unsimulatable cells (e.g. block RAM): still show the placement and timing, without values.
        const ice = r.design.unsimulated ? null : createIce40Simulator(r.design)
        if (ice) tlRef.current?.attachIce(ice, { background: true })
        setChip({ design: r.design, sim: ice })
        setPnr({ status: 'ok', ...info(r) })
        refresh()
      } catch (e) {
        if (id === requestId.current) setPnr({ status: 'failed', errors: [{ message: errorMessage(e) }] })
      }
    },
    [refresh, markReady],
  )

  /** Word-level FSM-D analysis after a successful synthesis; failures only affect the FSM-D tab. */
  const runAnalysis = useCallback(
    async (src: string, top: string, frontend: ShareFrontend, id: number, pre?: AnalysisResult) => {
      setAnalysis({ status: 'running' })
      try {
        const r = pre ?? (await analyzeDesign(src, top, { frontend }))
        if (id !== requestId.current) return
        setLog((l) => `${l}\n\n===== FSM-D analysis =====\n${r.log}`)
        if (r.ok) setAnalysis({ status: 'ok', analysis: r.analysis, ...info(r) })
        else
          setAnalysis({
            status: 'failed',
            errors: r.errors.length ? r.errors : [{ message: 'FSM-D analysis failed' }],
          })
      } catch (e) {
        if (id === requestId.current)
          setAnalysis({ status: 'failed', errors: [{ message: errorMessage(e) }] })
      }
    },
    [],
  )

  const runSynth = useCallback(
    async (src: string, req: FlowRequest): Promise<boolean> => {
      const id = ++requestId.current
      setBusy(true)
      setRunning(false)
      setPnr((p) => (p.status === 'failed' ? { status: 'idle' } : p))
      try {
        // Unedited example with default options: bundled results, no WASM needed (Phase 7).
        const plan = planFlows(src, req)
        const pre = plan.kind === 'precomputed' ? plan.results : undefined
        const r = pre ? pre.synth : await synthesize(src, req.top, { frontend: req.frontend })
        if (id !== requestId.current) return false
        if (!pre) markReady('yosys')
        setLog(r.log)
        setSynthInfo(r.ok ? info(r) : { warnings: [] })
        if (!r.ok) {
          setErrors(r.errors.length ? r.errors : [{ message: 'Synthesis failed (no error message)' }])
          return false
        }
        let sim: Simulator
        try {
          sim = createSimulator(r.netlist, r.top)
        } catch (e) {
          setErrors([{ message: `Simulator: ${errorMessage(e)}` }])
          return false
        }
        let rec = null
        try {
          rec = createTraceRecorder(sim, r.netlist, r.top, { maxSamples: MAX_SAMPLES })
        } catch (e) {
          console.error('Trace recorder failed', e)
        }
        const tl = new Timeline(sim, rec)
        // The iCE40 result usually arrives after the gate result (placement, then a time-sliced replay).
        tl.onOutcome = (o) => setTbRun((r) => (r && r.outcome.id === o.id ? { ...r, outcome: o } : r))
        tlRef.current?.cancelRun()
        tlRef.current = tl
        setTravelNote(null)
        setTbRun(null)
        setTbActiveLine(null)
        setErrors([])
        setSelectedCell(null)
        setSelectedInst(null)
        setCursorLine(null)
        const hierarchy = pickHierarchy(r, src)
        // Bundled example: its stored gate layout too, so the first paint needs no ELK download.
        const stored = pre ? loadExampleLayout(r.top) : undefined
        if (stored) seedLayout(r.netlist.modules[r.top], { hierarchy }, stored)
        const wanted = pendingCollapsed.current
        pendingCollapsed.current = null
        setCollapsed((prev) => validCollapsed(hierarchy, wanted ?? prev))
        setDesign({ netlist: r.netlist, top: r.top, sim, source: src, hierarchy })
        setChip(null)
        refresh()
        void runPnr(src, r.top, req.frontend, id, pre?.pnr)
        void runAnalysis(src, r.top, req.frontend, id, pre?.analysis)
        return true
      } catch (e) {
        if (id === requestId.current) setErrors([{ message: `Synthesis crashed: ${errorMessage(e)}` }])
        return false
      } finally {
        if (id === requestId.current) setBusy(false)
      }
    },
    [refresh, runPnr, runAnalysis, markReady],
  )

  const flow: FlowRequest = { frontend, top: linkTop }
  // Latest state for the Ctrl+Enter editor commands, the hash loader and runTests.
  const latest = useRef({ source, runSynth, flow, tbText, design })
  useEffect(() => {
    latest.current = { source, runSynth, flow, tbText, design }
  })

  // Show the one-time ~18 MB Yosys download (cached by the browser afterwards).
  useEffect(() => {
    let last = -1
    setSynthProgress((done, total) => {
      const pct = total > 0 ? Math.floor((100 * done) / total) : 0
      if (pct === last) return
      last = pct
      setDownloadPct(pct >= 100 ? null : pct)
      toolProgress('yosys', pct)
    })
    return () => setSynthProgress(undefined)
  }, [toolProgress])

  // First-time nextpnr chip-database download.
  useEffect(() => {
    let last = -1
    setPnrProgress((done, total) => {
      const pct = total > 0 ? Math.floor((100 * done) / total) : 0
      if (pct === last) return
      last = pct
      setPnrDownloadPct(pct >= 100 ? null : pct)
      toolProgress('nextpnr', pct)
    })
    return () => setPnrProgress(undefined)
  }, [toolProgress])

  /** Preload a tool once in the background (no-op until the engine provides preload). */
  const preloaded = useRef(new Set<EngineTool>())
  const warmUp = useCallback(
    async (t: EngineTool): Promise<boolean> => {
      if (preloaded.current.has(t)) return true
      preloaded.current.add(t)
      if (hasPreload)
        setTools((s) => (s[t].state === 'idle' ? { ...s, [t]: { state: 'downloading', pct: 0 } } : s))
      const ok = await preload(t)
      if (!hasPreload) return ok
      if (ok) markReady(t)
      else {
        preloaded.current.delete(t) // the next real run (or visit to the view) retries
        setTools((s) => (s[t].state === 'ready' ? s : { ...s, [t]: { state: 'failed' } }))
      }
      return ok
    },
    [markReady],
  )

  // After the first paint: warm up Yosys, then (when idle again) nextpnr.
  useEffect(() => {
    let cancelNext = () => {}
    const cancel = whenIdle(() => {
      void warmUp('yosys').then((ok) => {
        if (ok) cancelNext = whenIdle(() => void warmUp('nextpnr'))
      })
    })
    return () => {
      cancel()
      cancelNext()
    }
  }, [warmUp])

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
        setTbText(defaultTestbench(DEFAULT_SOURCE))
        pendingCollapsed.current = []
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
        setTbText(ex.testbench)
        pendingCollapsed.current = []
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
      setTbText(target.tb ?? defaultTestbench(target.src))
      if (target.tb !== undefined) setEditorTab('tb')
      if (target.view) setView(target.view)
      if (target.frontend) setFrontend(target.frontend)
      pendingCollapsed.current = target.collapsed ?? []
      void latest.current.runSynth(target.src, { frontend: fe, top: target.top })
    }
    void load()
    window.addEventListener('hashchange', load)
    return () => window.removeEventListener('hashchange', load)
  }, [])

  /**
   * Apply one action to both simulators (lockstep), then refresh the views. While viewing the past this
   * continues from there: the later samples are dropped, and the UI says so.
   */
  const perform = useCallback(
    (a: Action) => {
      const tl = tlRef.current
      if (!tl) return
      try {
        const { continuedFrom: c } = tl.perform(a)
        if (c) {
          setTravelNote(
            `Continued from cycle ${c.cycle} (sample #${c.sample}); ${c.dropped} later sample${c.dropped === 1 ? ' was' : 's were'} dropped.`,
          )
          // The run's later samples are gone: its markers no longer point anywhere.
          setTbRun((r) =>
            r &&
            !r.stale &&
            r.outcome.gate.ok &&
            r.outcome.gate.checks.some((k) => tl.rawIndex(k.sample, r.outcome) > c.sample)
              ? { ...r, stale: true }
              : r,
          )
        }
      } catch (e) {
        setErrors([{ message: errorMessage(e) }])
      }
      refresh({ stepped: a.t === 'step' })
    },
    [refresh],
  )

  /** Time travel: show sample `i` everywhere (gates, FPGA, FSM-D, inputs/outputs). At the end = live. */
  const viewSample = useCallback(
    (i: number) => {
      const tl = tlRef.current
      if (!tl) return
      setRunning(false)
      setTravelNote(null)
      tl.view(i)
      refresh()
    },
    [refresh],
  )

  const backToLive = useCallback(() => {
    tlRef.current?.live()
    setTravelNote(null)
    refresh()
  }, [refresh])

  /**
   * Run the testbench on the current design (re-synthesizing first if the source was edited). Runs in time
   * slices (the page stays responsive) with progress; cancelTests stops it.
   */
  const runTests = useCallback(async () => {
    const { source: src, runSynth: synth, flow: fl, tbText: text, design: d } = latest.current
    if (tbAbort.current) return
    const abort = new AbortController()
    tbAbort.current = abort
    setTbRunning(true)
    setEditorTab('tb')
    try {
      if (!d || d.source !== src) {
        if (!(await synth(src, fl))) return
      }
      const tl = tlRef.current
      if (!tl || abort.signal.aborted) return
      setRunning(false)
      setTravelNote(null)
      setTbActiveLine(null)
      setTbProgress({ cycles: 0, totalCycles: 0, iceCycles: null })
      setTbRun(null)
      let outcome: TbOutcome
      // Re-rendering the app is the costly part of a progress update: at most ~8 per second.
      let shown = 0
      try {
        outcome = await tl.runTestbenchAsync(text, startTestbench, {
          signal: abort.signal,
          onProgress: (p) => {
            const now = performance.now()
            if (now - shown < 120) return
            shown = now
            setTbProgress(p)
          },
        })
      } catch (e) {
        const gate: TestbenchResult = {
          ok: false,
          errors: [{ line: 1, message: `Testbench crashed: ${errorMessage(e)}` }],
        }
        outcome = { id: -1, gate, ice: { state: 'skipped' }, base: 0 }
      }
      // A newer design replaced this timeline meanwhile: its results don't apply.
      if (tlRef.current !== tl) return
      setTbRun({ outcome: tl.outcome?.id === outcome.id ? tl.outcome : outcome, stale: false })
      refresh()
    } finally {
      if (tbAbort.current === abort) tbAbort.current = null
      setTbRunning(false)
      setTbProgress(null)
    }
  }, [refresh])
  const cancelTests = useCallback(() => {
    tbAbort.current?.abort()
    tlRef.current?.cancelRun()
  }, [])
  const runTestsRef = useRef(runTests)
  useEffect(() => {
    runTestsRef.current = runTests
  })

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
    // addAction (not addCommand): keybindings stay per editor with two editors on the page.
    editor.addAction({
      id: 'fpga.synthesize',
      label: 'Synthesize',
      keybindings: [m.KeyMod.CtrlCmd | m.KeyCode.Enter],
      run: () => void latest.current.runSynth(editor.getValue(), latest.current.flow),
    })
    decorations.current = editor.createDecorationsCollection()
    timingDecorations.current = editor.createDecorationsCollection()
    // Only the user's own cursor moves link to gates (not programmatic ones like loading a design).
    editor.onDidChangeCursorPosition((e) => {
      if (e.source === 'mouse' || e.source === 'keyboard') setCursorLine(e.position.lineNumber)
    })
  }

  const onTbEditorMount: OnMount = (editor, m) => {
    tbEditorRef.current = editor
    setMonaco(m)
    editor.addAction({
      id: 'fpga.runTests',
      label: 'Run tests',
      keybindings: [m.KeyMod.CtrlCmd | m.KeyCode.Enter],
      run: () => void runTestsRef.current(),
    })
    tbDecorations.current = editor.createDecorationsCollection()
    setTbEditorReady(true)
  }

  /** Show a testbench line: switch to the Testbench tab, scroll there and highlight it. */
  const jumpToTbLine = (line: number) => {
    setEditorTab('tb')
    setTbActiveLine(line)
    const ed = tbEditorRef.current
    if (!ed) return
    requestAnimationFrame(() => {
      ed.revealLineInCenter(line)
      ed.setPosition({ lineNumber: line, column: 1 })
    })
  }

  /** Trace index of a check's moment, or null when it is gone (trace changed, or pushed out). */
  const checkIndex = (c: TbCheck): number | null => checkSampleIndex(c, tbRun, sampleBase, trace)

  /** A check result (row or waveform marker): jump to its moment and its line. */
  const openCheck = (c: TbCheck) => {
    const i = checkIndex(c)
    if (i !== null) viewSample(i)
    jumpToTbLine(c.line)
  }

  const jumpTo = (line: number) => {
    const ed = editorRef.current
    if (!ed) return
    ed.revealLineInCenter(line)
    ed.setPosition({ lineNumber: line, column: 1 })
    ed.focus()
  }

  const loadSource = (src: string) => {
    pendingCollapsed.current = []
    setSource(src)
    setLinkTop(undefined)
    setNotice(null)
    void runSynth(src, { frontend })
  }

  const onPickExample = (name: string) => {
    const ex = EXAMPLES.find((e) => e.name === name)
    if (!ex) return
    setExampleName(name)
    setTbText(ex.testbench)
    setFileName(null)
    setUrlHash(exampleHash(name))
    loadSource(ex.source)
  }

  const onUpload = async (file: File | undefined) => {
    if (!file) return
    const text = await file.text()
    setExampleName('')
    setFileName(file.name)
    setTbText(STARTER_TESTBENCH)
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
    const tbDefault = tbText === defaultTestbench(source)
    const plain =
      ex &&
      ex.source === source &&
      view === 'gates' &&
      frontend === 'auto' &&
      !linkTop &&
      !collapsed.size &&
      tbDefault
    const hash = plain
      ? exampleHash(ex.name)
      : await encodeShareHash({
          src: source,
          top: linkTop,
          view,
          frontend,
          collapsed: [...collapsed],
          tb: tbDefault ? undefined : tbText,
        })
    setUrlHash(hash)
    if (await copyText(location.href)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } else setNotice('Copying failed — the link is in the address bar.')
  }

  const toggleInput = (port: string, bit: number) => {
    const cur = tlRef.current?.sim.getPortValues()[port]
    if (cur) perform({ t: 'set', port, value: toggleBit(cur, bit) })
  }

  const onCircuitEvent = (e: RenderEvent) => {
    if (e.type === 'toggleInput') toggleInput(e.port, e.bit)
    else {
      setSelectedCell(e.cell)
      if (e.cell !== null) {
        setSelectedInst(null)
        setCursorLine(null)
      }
    }
  }

  const onSelectInstance = (path: string | null) => {
    setSelectedInst(path)
    if (path !== null) {
      setSelectedCell(null)
      setCursorLine(null)
    }
  }

  const onChipEvent = (e: RenderEvent) => {
    if (e.type === 'toggleInput') toggleInput(e.port, e.bit)
  }

  const exportVcd = () => {
    const rec = tlRef.current?.rec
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
      .map(
        ([n, f]) =>
          `${n}: ${USED_LABEL[f!.frontend!]}${f!.warnings.length ? ' (fallback)' : ''}${
            f!.precomputed ? ' (precomputed example)' : ''
          }`,
      )
    const fallback = flows.some(([, f]) => f && f.warnings.length > 0)
    const fe = synthInfo.frontend
    if (!fe) return null // latest synthesis failed: the diagram is stale, don't claim it parsed
    return {
      text: USED_LABEL[fe],
      fallback,
      title:
        `Parsed by\n${lines.join('\n')}${fallback ? '\nThe preferred parser failed; see the warnings.' : ''}` +
        (synthInfo.precomputed
          ? '\nPrecomputed example: shown from bundled results. Edit the code or change the parser to run Yosys.'
          : ''),
    }
  })()

  // Opening the FPGA view for a design without bundled results: make sure nextpnr is on its way.
  const pnrPrecomputed = pnr.status === 'ok' && !!pnr.precomputed
  const openFpga = () => {
    setView('fpga')
    if (design && !pnrPrecomputed) void warmUp('nextpnr')
  }

  /** Small non-blocking status: "Synthesizer: downloading 42%" → "ready". */
  const toolStatus = (['yosys', 'nextpnr'] as const)
    .filter((t) => tools[t].state !== 'idle' && !(t === 'nextpnr' && tools.yosys.state !== 'ready'))
    .map((t) => {
      const st = tools[t]
      const text =
        st.state === 'downloading'
          ? st.pct >= 100
            ? 'starting…'
            : `downloading ${st.pct}%`
          : st.state === 'ready'
            ? 'ready'
            : 'download failed (retries on next run)'
      return { t, state: st.state, text: `${TOOL_LABEL[t]}: ${text}` }
    })
  const toolsTitle = `One-time downloads, cached afterwards: synthesizer ${TOOL_SIZE.yosys}, FPGA tools ${TOOL_SIZE.nextpnr} more.`
  const fsms = analysis.status === 'ok' ? analysis.analysis.fsms : undefined
  const hasClock = !!sim?.ports.some((p) => p.isClock)
  // Exactly the bits Step pulses: "clk", or "p[0]" when only part of a port is a clock.
  const clockBitNames = (sim?.ports ?? []).flatMap((p) => {
    const bits = p.clockBits ?? (p.isClock ? [...Array(p.width).keys()] : [])
    return bits.length === p.width && bits.length > 0 ? [p.name] : bits.map((i) => `${p.name}[${i}]`)
  })
  const unclockedFlops = sim?.unclockedFlops ?? 0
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
    const scope = cell.attributes?.scopename
    const lines = cellLines(design.netlist, design.top, selectedCell)
    const where = `${scope ? `  in ${scope}` : ''}${lines.length ? `  (line ${lines.join(', ')})` : ''}`
    return `${cell.type.replace(/^\$_|_$/g, '')}  ${cell.hide_name ? '' : selectedCell + '  '}${pins.join(' ')}${where}`
  }, [design, selectedCell, snap.values])

  // Source-line linking (Phase 6), only while the editor still shows the synthesized source.
  const linkActive = !!design && design.source === source
  const highlightLines = useMemo(
    () => (linkActive && view === 'gates' && cursorLine !== null ? new Set([cursorLine]) : null),
    [linkActive, view, cursorLine],
  )
  const selectionLines = useMemo(() => {
    if (!design || !linkActive || view !== 'gates') return []
    if (selectedCell) return cellLines(design.netlist, design.top, selectedCell)
    return instanceLines(design.hierarchy, selectedInst)
  }, [design, linkActive, view, selectedCell, selectedInst])
  const selectionKey = selectionLines.join(',')

  // Highlight the selection's source lines in the editor and scroll there.
  useEffect(() => {
    const deco = decorations.current
    const ed = editorRef.current
    if (!deco || !ed || !monaco) return
    const lines = selectionKey ? selectionKey.split(',').map(Number) : []
    deco.set(
      lines.map((l) => ({
        range: new monaco.Range(l, 1, l, 1),
        options: {
          isWholeLine: true,
          className: 'src-link-line',
          linesDecorationsClassName: 'src-link-glyph',
          overviewRuler: { color: '#ffc94d', position: monaco.editor.OverviewRulerLane.Center },
        },
      })),
    )
    if (lines.length) ed.revealLinesInCenterIfOutsideViewport(lines[0], lines[lines.length - 1])
  }, [selectionKey, monaco])

  // Testbench problems: the last run's errors, else (as you type) the engine's parse errors.
  const tbLiveErrors = useMemo<TbError[]>(() => {
    if (!hasTestbenchRunner || !sim) return []
    const p = parseTestbench(tbText, sim.ports)
    return p.ok ? [] : p.errors
  }, [tbText, sim])
  const tbResult = tbRun?.outcome.gate ?? null
  const tbErrors: TbError[] = tbResult && !tbResult.ok ? tbResult.errors : tbLiveErrors
  const tbChecks = useMemo(() => (tbResult?.ok ? tbResult.checks : []), [tbResult])
  const tbMismatch = tbRun?.outcome.mismatch ?? null
  /** For the FPGA status: placed but not simulatable (e.g. block RAM) counts as unavailable. */
  const placement = pnr.status === 'ok' && chip?.design.unsimulated ? 'unsimulated' : pnr.status
  const tbMismatchCheck = tbMismatch ? tbChecks[tbMismatch.check] : undefined

  // Testbench editor: error underlines (like source errors) and ✓/✗ gutter marks per check line.
  useEffect(() => {
    const ed = tbEditorRef.current
    const model = ed?.getModel()
    if (!model || !monaco || !tbEditorReady) return
    const lines = model.getLineCount()
    const clamp = (l: number) => Math.min(Math.max(1, l), lines)
    monaco.editor.setModelMarkers(
      model,
      'tb',
      tbErrors.map((e) => {
        const line = clamp(e.line)
        return {
          startLineNumber: line,
          endLineNumber: line,
          startColumn: e.col ?? 1,
          endColumn: model.getLineMaxColumn(line),
          message: e.message,
          severity: monaco.MarkerSeverity.Error,
        }
      }),
    )
    const status = lineStatus(tbChecks)
    tbDecorations.current?.set([
      ...[...status].map(([l, st]) => ({
        range: new monaco.Range(clamp(l), 1, clamp(l), 1),
        options: {
          glyphMarginClassName: `tb-glyph tb-glyph-${st}`,
          glyphMarginHoverMessage: {
            value: tbChecks
              .filter((c) => c.line === l)
              .map((c) => `${c.pass ? '✓' : '✗'} ${describeCheck(c)}`)
              .join('\n\n'),
          },
          overviewRuler:
            st === 'fail' ? { color: '#ff5c6c', position: monaco.editor.OverviewRulerLane.Left } : undefined,
        },
      })),
      ...(tbActiveLine !== null
        ? [
            {
              range: new monaco.Range(clamp(tbActiveLine), 1, clamp(tbActiveLine), 1),
              options: { isWholeLine: true, className: 'tb-active-line' },
            },
          ]
        : []),
    ])
  }, [tbErrors, tbChecks, tbActiveLine, monaco, tbEditorReady])

  const waveMarkers = useMemo<WaveMarker[]>(
    () =>
      tbRun && !tbRun.stale
        ? tbChecks.flatMap((c, i) => {
            // Samples pushed out of the history (long runs) have no marker.
            const sample = checkSampleIndex(c, tbRun, sampleBase, trace)
            if (sample === null) return []
            return [
              {
                id: i,
                sample,
                pass: c.pass,
                label: `${c.pass ? '✓' : '✗'} line ${c.line}: ${c.message ? `${c.message} — ` : ''}${describeCheck(c)}`,
              },
            ]
          })
        : [],
    // `trace`: a new sample can push old ones out, which moves every index.
    [tbRun, tbChecks, sampleBase, trace],
  )

  const selectedInstInfo = useMemo(() => {
    if (!design || !selectedInst) return null
    const n = findInstance(design.hierarchy, selectedInst)
    if (!n) return null
    return `instance ${instanceTitle(n)}${n.instanceSrc ? `  (line ${n.instanceSrc.line})` : ''}`
  }, [design, selectedInst])

  // Phase 10: timing. Gate depth is pure and fast; a failure only hides the gate part of the panel.
  const gateDepth = useMemo(() => {
    if (!design) return null
    try {
      return analyzeGateDepth(design.netlist, design.top)
    } catch (e) {
      console.error('Gate depth failed', e)
      return null
    }
  }, [design])
  const timingFpga: TimingFpgaState =
    pnr.status === 'ok' ? { status: 'ok', report: chip?.design.timing } : pnr
  const fpgaPath = pickFpgaPath(chip?.design.timing, timing.fpga)
  const gatePath = pickGatePath(gateDepth, timing.gate)
  const chipPath = useMemo(
    () => (timing.show && chip && fpgaPath ? chipHighlight(chip.design, fpgaPath) : null),
    [timing.show, chip, fpgaPath],
  )
  const gatePathHl = useMemo(
    () => (timing.show && gatePath ? gateHighlight(gatePath) : null),
    [timing.show, gatePath],
  )
  const timingLines =
    !timing.show || !linkActive ? [] : ((view === 'gates' ? gatePath : fpgaPath)?.lines ?? [])
  const timingKey = timingLines.join(',')
  useEffect(() => {
    const deco = timingDecorations.current
    if (!deco || !monaco) return
    const lines = timingKey ? timingKey.split(',').map(Number) : []
    deco.set(
      lines.map((l) => ({
        range: new monaco.Range(l, 1, l, 1),
        options: {
          isWholeLine: true,
          className: 'timing-line',
          linesDecorationsClassName: 'timing-glyph',
          overviewRuler: { color: '#ff9f43', position: monaco.editor.OverviewRulerLane.Right },
        },
      })),
    )
  }, [timingKey, monaco])
  const onTimingStep = (r: StepRow) => {
    openFpga()
    setChipFocus((f) => ({ cell: r.cell, loc: r.loc, seq: (f?.seq ?? 0) + 1 }))
  }

  const isModified = exampleName !== '' && EXAMPLES.find((e) => e.name === exampleName)?.source !== source

  return (
    <div className={`app${focusMode ? ' focus' : ''}`}>
      <header className="toolbar">
        <span className="brand">FPGA Visualizer</span>
        <AboutSimulator />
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
            onClick={openFpga}
            title={
              pnr.status === 'failed'
                ? 'Place & route failed'
                : chip?.design.unsimulated
                  ? `Placed on an iCE40-HX1K. ${chip.design.unsimulated.error.message}`
                  : 'Design placed on an iCE40-HX1K'
            }
          >
            FPGA
            {pnr.status === 'running' && <span className="spinner" />}
            {(pnr.status === 'failed' || (pnr.status === 'ok' && chip?.design.unsimulated)) && (
              <span className="warn">!</span>
            )}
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
          title={
            clockBitNames.length > 0
              ? `Step pulses ${clockBitNames.join(', ')} (1 then 0)`
              : 'No clock input: Step only advances the cycle counter'
          }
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
        <span className="toolbar-spacer" />
        {toolStatus.some((x) => x.state !== 'ready') && (
          <span className="tool-status" title={toolsTitle}>
            {toolStatus
              .filter((x) => x.state !== 'ready')
              .map((x) => (
                <span key={x.t} className={`tool tool-${x.state}`}>
                  {x.text}
                </span>
              ))}
          </span>
        )}
        <span
          className={`cycle${viewing !== null ? ' past' : ''}`}
          title={viewing !== null ? 'Viewing the past' : undefined}
        >
          {viewing !== null && '⏪ '}cycle <b>{snap.cycle}</b>
        </span>
        <button
          type="button"
          className={`btn${focusMode ? ' on' : ''}`}
          aria-pressed={focusMode}
          onClick={toggleFocusMode}
          title={
            focusMode
              ? 'Show the editor and waveform again (F or Esc)'
              : 'Give the diagram the whole window (F)'
          }
          aria-label="Focus"
        >
          <span className="focus-icon" aria-hidden="true">
            ⛶
          </span>
          <span className="focus-text">Focus</span>
        </button>
        <AdvancedMenu
          parser={frontend}
          parserOptions={(Object.keys(FRONTEND_LABEL) as ShareFrontend[]).map((f) => ({
            value: f,
            label: FRONTEND_LABEL[f],
          }))}
          onParserChange={onPickFrontend}
          usedBadge={usedBadge}
          tools={toolStatus}
          toolsTitle={toolsTitle}
        >
          <div className="adv-row adv-keys">
            <span className="adv-label">Keys</span>
            <span>
              <kbd>F</kbd> focus the diagram · <kbd>Ctrl/⌘</kbd>+<kbd>Enter</kbd> synthesize / run tests
            </span>
          </div>
        </AdvancedMenu>
      </header>

      {notice && (
        <div className="notice" role="status">
          {notice}
          <button type="button" className="link" onClick={() => setNotice(null)} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
      {sim && unclockedFlops > 0 && (
        <div className="notice" role="status">
          {hasClock
            ? `${unclockedFlops} flip-flop${unclockedFlops > 1 ? 's have a clock' : ' has a clock'} that is not an input (e.g. a gated clock): Step pulses only ${clockBitNames.join(', ')}; drive the other clock manually.`
            : 'No clock input recognized (e.g. a gated clock) — Step only advances the cycle counter; drive the clock input manually.'}
        </div>
      )}
      <div className="main">
        <section className="left">
          <div className="editor-tabs" role="tablist" aria-label="Editor">
            <button
              type="button"
              role="tab"
              aria-selected={editorTab === 'source'}
              className={editorTab === 'source' ? 'on' : ''}
              onClick={() => setEditorTab('source')}
            >
              Design
              {allErrors.length > 0 && <span className="warn">!</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={editorTab === 'tb'}
              className={editorTab === 'tb' ? 'on' : ''}
              onClick={() => setEditorTab('tb')}
              title="Testbench: set / step / reset / check"
            >
              Testbench
              {tbResult?.ok && (
                <span className={`tb-count ${tbResult.failed ? 'fail' : 'pass'}`}>
                  {tbResult.failed ? `✗${tbResult.failed}` : `✓${tbResult.passed}`}
                </span>
              )}
              {tbMismatch && (
                <span className="tb-count fail" title="Gate and FPGA simulations disagree">
                  {' '}
                  ≠
                </span>
              )}
              {tbErrors.length > 0 && <span className="warn">!</span>}
            </button>
            <span className="tab-spacer" />
            {tbRunning ? (
              <button
                type="button"
                className="btn small"
                onClick={cancelTests}
                title="Stop the testbench run (the results cover the checks so far)"
              >
                <span className="spinner" /> {tbProgressText(tbProgress)} · Cancel
              </button>
            ) : (
              <button
                type="button"
                className="btn primary small"
                disabled={busy || !design}
                onClick={() => void runTests()}
                title="Run the testbench on the design (Ctrl/Cmd+Enter in the testbench editor)"
              >
                ▶ Run tests
              </button>
            )}
          </div>
          <div className={`editor${editorTab === 'source' ? '' : ' view-hidden'}`}>
            <Suspense fallback={<div className="placeholder">Loading editor…</div>}>
              <EditorPane
                language="systemverilog"
                theme="vs-dark"
                value={source}
                onChange={(v) => setSource(v ?? '')}
                onMount={onEditorMount}
                options={{
                  minimap: { enabled: false },
                  fontSize: 13,
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                }}
              />
            </Suspense>
          </div>
          <div className={`editor${editorTab === 'tb' ? '' : ' view-hidden'}`}>
            <Suspense fallback={<div className="placeholder">Loading editor…</div>}>
              <EditorPane
                path="testbench.tb"
                language={TB_LANGUAGE}
                theme="vs-dark"
                value={tbText}
                onChange={(v) => setTbText(v ?? '')}
                onMount={onTbEditorMount}
                options={{
                  minimap: { enabled: false },
                  fontSize: 13,
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                  glyphMargin: true,
                }}
              />
            </Suspense>
          </div>
          {editorTab === 'tb' && (
            <div
              className={`errors tb-results${tbErrors.length || (tbResult?.ok && tbResult.failed) ? ' has-errors' : ''}`}
            >
              <div className="errors-head">
                {tbErrors.length ? (
                  `${tbErrors.length} testbench error${tbErrors.length > 1 ? 's' : ''}`
                ) : tbRun && tbResult?.ok ? (
                  <>
                    <span className={`tb-status ${gateStatus(tbRun.outcome).kind}`}>
                      Gate: {gateStatus(tbRun.outcome).text}
                    </span>
                    {' · '}
                    <span className={`tb-status ${fpgaStatus(tbRun.outcome, placement).kind}`}>
                      FPGA: {fpgaStatus(tbRun.outcome, placement).text}
                    </span>
                  </>
                ) : tbRunning ? (
                  `Running… ${tbProgressText(tbProgress)}`
                ) : (
                  'Not run yet'
                )}
                {tbResult?.ok && (
                  <span className="muted">
                    {' '}
                    · {tbResult.cycles.toLocaleString('en-US')} cycle{tbResult.cycles === 1 ? '' : 's'}
                    {tbRun?.outcome.cancelled ? ` · stopped at line ${tbRun.outcome.cancelled.line}` : ''}
                    {tbRun?.stale ? ' · trace changed since the run' : ''}
                  </span>
                )}
                {design && design.source !== source && (
                  <span className="muted"> · design edited: Run tests synthesizes first</span>
                )}
              </div>
              <ul>
                {!tbErrors.length && tbMismatch && tbMismatchCheck && (
                  <li className="tb-row fail tb-mismatch">
                    <button
                      type="button"
                      className="tb-row-btn"
                      onClick={() => openCheck(tbMismatchCheck)}
                      title="Jump to the first check where the gate-level and FPGA simulations disagree"
                    >
                      <span className="tb-mark">≠</span>
                      <span className="err-line">line {tbMismatch.line}</span>
                      <span className="tb-msg">
                        <b>Gate and FPGA disagree </b>
                        <span className="muted">{describeMismatch(tbMismatch)}</span>
                      </span>
                    </button>
                  </li>
                )}
                {tbErrors.map((e, i) => (
                  <li key={`e${i}`}>
                    <button type="button" className="err-line" onClick={() => jumpToTbLine(e.line)}>
                      line {e.line}
                    </button>
                    <span>{e.message}</span>
                  </li>
                ))}
                {!tbErrors.length &&
                  tbChecks.map((c, i) => (
                    <li key={i} className={`tb-row${c.pass ? ' pass' : ' fail'}`}>
                      <button
                        type="button"
                        className="tb-row-btn"
                        onClick={() => openCheck(c)}
                        title={
                          checkIndex(c) === null
                            ? 'Show this line (the trace changed since the run, so its moment is gone)'
                            : `Jump to cycle ${c.cycle} (sample #${checkIndex(c)})`
                        }
                      >
                        <span className="tb-mark">{c.pass ? '✓' : '✗'}</span>
                        <span className="err-line">line {c.line}</span>
                        <span className="tb-msg">
                          {c.message && <b>{c.message} </b>}
                          <span className={c.message ? 'muted' : ''}>{describeCheck(c)}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                {!tbErrors.length && tbResult?.ok && !tbChecks.length && (
                  <li className="muted">The testbench ran but has no check/expect lines.</li>
                )}
              </ul>
            </div>
          )}
          <div
            className={`errors${allErrors.length ? ' has-errors' : ''}${editorTab === 'source' ? '' : ' view-hidden'}`}
          >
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
          {exampleName === 'counter4' && !tryThisDismissed && design && (
            <TryThisCard
              input={{
                ran: !!tbRun,
                past: viewing !== null,
                count: snap.ports.count ? bitsToNumber(snap.ports.count) : null,
                cycle: snap.cycle,
              }}
              onDismiss={() => {
                dismissTryThis()
                setTryThisDismissed(true)
              }}
            />
          )}
          <div className={`circuit${view === 'gates' ? '' : ' view-hidden'}`}>
            {design ? (
              <CircuitView
                netlist={design.netlist}
                top={design.top}
                values={snap.values}
                onEvent={onCircuitEvent}
                hierarchy={design.hierarchy}
                collapsed={collapsed}
                onCollapsedChange={setCollapsed}
                highlightLines={highlightLines}
                onSelectInstance={onSelectInstance}
                onBackgroundClick={() => setCursorLine(null)}
                pathCells={gatePathHl?.cells}
                pathBits={gatePathHl?.bits}
              />
            ) : (
              <div className="placeholder">
                {downloadPct !== null ? (
                  <div className="download">
                    <div>
                      Downloading the Yosys synthesizer (one time, {TOOL_SIZE.yosys})… {downloadPct}%
                    </div>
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
                pathHighlight={chipPath}
                focus={chipFocus}
              />
            ) : (
              <div className="placeholder">
                {pnr.status === 'running' ? (
                  pnrDownloadPct !== null ? (
                    <div className="download">
                      <div>
                        Downloading the FPGA tools and iCE40-HX1K chip database (one time, {TOOL_SIZE.nextpnr}
                        )… {pnrDownloadPct}%
                      </div>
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
                    <b>
                      {pnr.errors.some((e) => e.kind === 'too-large')
                        ? "Doesn't fit on the iCE40-HX1K."
                        : 'Place & route failed.'}
                    </b>
                    <div>{pnrFailureReason(pnr.errors)}</div>
                    <div>
                      The gate view and gate depth still work. Details are in the error panel ([P&amp;R]).
                    </div>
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
          {design && (
            <TimingPanel
              fpga={timingFpga}
              fpgaPath={fpgaPath}
              onPickFpgaKind={(k) => setTiming((t) => ({ ...t, fpga: k }))}
              gates={gateDepth && { report: gateDepth, mod: design.netlist.modules[design.top] }}
              gatePath={gatePath}
              onPickGateKind={(k) => setTiming((t) => ({ ...t, gate: k }))}
              show={timing.show}
              onShowChange={(show) => setTiming((t) => ({ ...t, show }))}
              onStep={onTimingStep}
            />
          )}
          {viewing !== null && trace && (
            <div
              className="travel-banner"
              role="status"
              title="Changing an input or stepping continues from this moment and drops the later samples."
            >
              <span>
                ⏪ Viewing cycle <b>{trace.samples[viewing]?.cycle ?? '?'}</b>{' '}
                <span className="muted">
                  · sample {viewing}/{trace.samples.length - 1} · inputs or Step continue from here
                </span>
              </span>
              <button type="button" className="btn small" onClick={backToLive}>
                Back to live
              </button>
            </div>
          )}
          {travelNote && viewing === null && (
            <div className="travel-banner note" role="status">
              <span>{travelNote}</span>
              <button type="button" className="link" onClick={() => setTravelNote(null)} aria-label="Dismiss">
                ×
              </button>
            </div>
          )}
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
                    cursor={viewing ?? Math.max(0, trace.samples.length - 1)}
                    onCursorChange={viewSample}
                    onExportVcd={exportVcd}
                    hierarchy={design?.hierarchy}
                    markers={waveMarkers}
                    onMarkerClick={(m) => {
                      const c = tbChecks[m.id]
                      if (c) openCheck(c)
                    }}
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
            {(selectedInfo ?? selectedInstInfo) && view === 'gates' && (
              <div className="io-group">
                <span className="io-title">Selected</span>
                <code>{selectedInfo ?? selectedInstInfo}</code>
                {selectedInfo && linkActive && !selectionLines.length && (
                  <span className="muted" title="This gate has no source location (e.g. added by Yosys)">
                    no source line
                  </span>
                )}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
