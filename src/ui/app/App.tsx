import type { OnMount } from '@monaco-editor/react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { EXAMPLES } from '../../shared/examples.ts'
import { lutInitToVerilog } from '../../shared/ice40.ts'
import type { Logic, PathKind, RenderEvent, TbCheck } from '../../shared/types.ts'
import { ChipView } from '../chip/index.ts'
import { FsmdView } from '../fsmd/index.ts'
import { CircuitView } from '../render/index.ts'
import { WaveformView } from '../wave/index.ts'
import { AboutSimulator } from './AboutSimulator.tsx'
import { allFlowErrors, allFlowWarnings, parsedByBadge } from './designFlow.ts'
import { analyzeGateDepth, synthesize } from './engine.ts'
import type { FlowRequest } from './flows.ts'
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
import { tbProgressText } from './testbenchRun.ts'
import { cellLines, instanceLines, validCollapsed } from './sourceLink.ts'
import { findInstance, instanceTitle } from '../render/hierarchy.ts'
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
import { TOOL_SIZE, TOOLS_TITLE } from './toolchain.ts'
import { useDesignFlow } from './useDesignFlow.ts'
import { useLatest } from './useLatest.ts'
import { useTestbenchRun } from './useTestbenchRun.ts'
import { useTimeline } from './useTimeline.ts'
import { useToolchain } from './useToolchain.ts'
import {
  BrandMark,
  CheckIcon,
  FocusIcon,
  LinkIcon,
  PauseIcon,
  PlayIcon,
  ResetIcon,
  RewindIcon,
  StepIcon,
  UploadIcon,
} from './toolbarIcons.tsx'
import './App.css'

type MonacoEditor = Parameters<OnMount>[0]
type Monaco = Parameters<OnMount>[1]

const EditorPane = lazy(() => import('./EditorPane.tsx'))

type ViewName = ShareView

const FRONTEND_KEY = 'fpga-visualizer.frontend'
const FRONTEND_LABEL: Record<ShareFrontend, string> = {
  auto: 'Auto',
  slang: 'SystemVerilog (slang)',
  verilog: 'Legacy (read_verilog)',
}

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

const DEFAULT_EXAMPLE = 'counter4'
const DEFAULT_SOURCE = EXAMPLES.find((e) => e.name === DEFAULT_EXAMPLE)!.source
const TB_LANGUAGE = 'fpga-testbench' // registered in monacoSetup.ts
type EditorTab = 'source' | 'tb'

/** "Explode a LUT": the LUT function as a tiny module, through the normal gate-level synthesizer. */
const explodeLut = (init: string) => synthesize(lutInitToVerilog(init), 'lut4')

export function App() {
  const [exampleName, setExampleName] = useState(DEFAULT_EXAMPLE)
  const [fileName, setFileName] = useState<string | null>(null)
  const [source, setSource] = useState(DEFAULT_SOURCE)
  const [frontend, setFrontend] = useState<ShareFrontend>(loadFrontend)
  /** Top module requested by a share link (cleared when another design is loaded). */
  const [linkTop, setLinkTop] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [showLog, setShowLog] = useState(false)
  const [selectedCell, setSelectedCell] = useState<string | null>(null)
  /** Selected instance box in the gate view. */
  const [selectedInst, setSelectedInst] = useState<string | null>(null)
  /** Collapsed instance paths in the gate view. */
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  /** Editor line the user clicked/moved to: its gates are highlighted in the gate view. */
  const [cursorLine, setCursorLine] = useState<number | null>(null)
  const [view, setView] = useState<ViewName>('gates')
  const [editorTab, setEditorTab] = useState<EditorTab>('source')
  const [tbText, setTbText] = useState(() => defaultTestbench(DEFAULT_SOURCE))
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

  const editorRef = useRef<MonacoEditor | null>(null)
  const tbEditorRef = useRef<MonacoEditor | null>(null)
  const tbDecorations = useRef<ReturnType<MonacoEditor['createDecorationsCollection']> | null>(null)
  const [tbEditorReady, setTbEditorReady] = useState(false)
  const [monaco, setMonaco] = useState<Monaco | null>(null)
  /** Collapsed paths to apply to the next synthesized design (from a link, or [] for a new design). */
  const pendingCollapsed = useRef<string[] | null>(null)
  const decorations = useRef<ReturnType<MonacoEditor['createDecorationsCollection']> | null>(null)
  const timingDecorations = useRef<ReturnType<MonacoEditor['createDecorationsCollection']> | null>(null)

  /** The engine's WASM tools: downloads and background preloading. */
  const {
    rows: toolStatus,
    synthDownloadPct: downloadPct,
    pnrDownloadPct,
    markReady,
    warmUp,
  } = useToolchain()

  /** Both simulators, the waveform recorder, time travel and the clock (useTimeline.ts). */
  const timeline = useTimeline({
    onError: (message) => setErrors([{ message }]),
    // The run's later samples are gone: its markers no longer point anywhere.
    onContinued: (c, tl) => tb.continued(c, tl),
  })
  const {
    tlRef,
    snap,
    trace,
    sampleBase,
    viewing,
    travelNote,
    setTravelNote,
    running,
    setRunning,
    hz,
    setHz,
    perform,
    viewSample,
    backToLive,
  } = timeline

  /** Synthesis, then place & route and FSM-D analysis (useDesignFlow.ts). */
  const { busy, errors, setErrors, log, synthInfo, design, chip, pnr, analysis, runSynth } = useDesignFlow({
    timeline,
    markReady,
    onDesign: (d, tl) => {
      tb.attach(tl)
      setSelectedCell(null)
      setSelectedInst(null)
      setCursorLine(null)
      const wanted = pendingCollapsed.current
      pendingCollapsed.current = null
      setCollapsed((prev) => validCollapsed(d.hierarchy, wanted ?? prev))
    },
  })

  const flow: FlowRequest = { frontend, top: linkTop }
  const sim = design?.sim ?? null

  /** Testbench runs: chunked, cancellable, separate Gate and FPGA verdicts (useTestbenchRun.ts). */
  const tb = useTestbenchRun({
    tlRef,
    refresh: timeline.refresh,
    text: tbText,
    sim,
    trace,
    sampleBase,
    onOpen: () => setEditorTab('tb'),
    prepare: () => (!design || design.source !== source ? runSynth(source, flow) : true),
    onStart: () => {
      setRunning(false)
      setTravelNote(null)
    },
  })
  const {
    run: tbRun,
    running: tbRunning,
    progress: tbProgress,
    activeLine: tbActiveLine,
    setActiveLine: setTbActiveLine,
    result: tbResult,
    errors: tbErrors,
    checks: tbChecks,
    mismatch: tbMismatch,
    mismatchCheck: tbMismatchCheck,
    markers: waveMarkers,
    checkIndex,
    runTests,
    cancel: cancelTests,
  } = tb

  // Latest state for the Ctrl+Enter editor command and the hash loader.
  const latest = useLatest({ runSynth, flow })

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
  }, [latest])

  const allErrors = useMemo(() => allFlowErrors(errors, pnr, analysis), [errors, pnr, analysis])
  /** Fallback notes (e.g. slang's errors when read_verilog was used instead). */
  const allWarnings = useMemo(() => allFlowWarnings(synthInfo, pnr, analysis), [synthInfo, pnr, analysis])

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
      run: () => void runTests(),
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

  /** "Parsed by" badge: the gate synthesis frontend; the tooltip lists every flow. */
  const usedBadge = parsedByBadge(!!design, synthInfo, pnr, analysis)

  // Opening the FPGA view for a design without bundled results: make sure nextpnr is on its way.
  const pnrPrecomputed = pnr.status === 'ok' && !!pnr.precomputed
  const openFpga = () => {
    setView('fpga')
    if (design && !pnrPrecomputed) void warmUp('nextpnr')
  }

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

  /** For the FPGA status: placed but not simulatable (e.g. block RAM) counts as unavailable. */
  const placement = pnr.status === 'ok' && chip?.design.unsimulated ? 'unsimulated' : pnr.status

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
        <span className="brand">
          <BrandMark />
          <span className="brand-name">FPGA Visualizer</span>
        </span>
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
        <label className="btn upload" title="Open a .sv / .v file from your computer">
          <UploadIcon />
          <span className="btn-label">Upload…</span>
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
              {downloadPct !== null ? (
                <span>
                  <span className="synth-long">Loading </span>Yosys {downloadPct}%
                </span>
              ) : (
                'Synthesizing…'
              )}
            </>
          ) : (
            'Synthesize'
          )}
        </button>
        <button
          type="button"
          className={`btn copy${copied ? ' copied' : ''}`}
          onClick={() => void copyLink()}
          title="Copy a link to this design"
        >
          {copied ? (
            <>
              <CheckIcon />
              <span className="btn-label">Copied</span>
            </>
          ) : (
            <>
              <LinkIcon />
              <span className="btn-label">Copy link</span>
            </>
          )}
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
        <div className="transport">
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
            <StepIcon />
            <span className="btn-label">Step</span>
          </button>
          {running ? (
            <button
              type="button"
              className="btn on"
              onClick={() => setRunning(false)}
              title="Pause the clock"
            >
              <PauseIcon />
              <span className="btn-label">Pause</span>
            </button>
          ) : (
            <button
              type="button"
              className="btn"
              disabled={!sim || !hasClock}
              onClick={() => setRunning(true)}
              title="Run the clock continuously"
            >
              <PlayIcon />
              <span className="btn-label">Run</span>
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={!sim}
            onClick={() => {
              setRunning(false)
              perform({ t: 'reset' })
            }}
            title="Reset the simulation to cycle 0"
          >
            <ResetIcon />
            <span className="btn-label">Reset</span>
          </button>
        </div>
        <label className="speed" title="Clock speed while running">
          <input
            type="range"
            min={1}
            max={30}
            value={hz}
            onChange={(e) => setHz(Number(e.target.value))}
            style={{ '--pct': `${((hz - 1) / 29) * 100}%` } as React.CSSProperties}
          />
          <span className="speed-val">{hz} Hz</span>
        </label>
        <span className="toolbar-spacer" />
        {toolStatus.some((x) => x.state !== 'ready') && (
          <span className="tool-status" title={TOOLS_TITLE}>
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
          {viewing !== null && <RewindIcon />}
          <span className="cycle-label">cycle</span> <b>{snap.cycle}</b>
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
            <FocusIcon />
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
          toolsTitle={TOOLS_TITLE}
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
                <svg className="tb-run-icon" viewBox="0 0 10 10" aria-hidden="true">
                  <path d="M2 1.2v7.6a.6.6 0 0 0 .9.5l6-3.8a.6.6 0 0 0 0-1L2.9.7a.6.6 0 0 0-.9.5z" />
                </svg>
                Run tests
              </button>
            )}
          </div>
          <div className={`editor${editorTab === 'source' ? '' : ' view-hidden'}`}>
            <Suspense fallback={<div className="placeholder">Loading editor…</div>}>
              <EditorPane
                language="systemverilog"
                theme="fpga-dark"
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
                theme="fpga-dark"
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
                    <span className="muted">·</span>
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
                <svg className="travel-icon" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                  <path d="M8 3 2 8l6 5zM14 3 8 8l6 5z" fill="currentColor" />
                </svg>
                Viewing cycle <b>{trace.samples[viewing]?.cycle ?? '?'}</b>{' '}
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
                <button
                  type="button"
                  className="link"
                  onClick={() => setWaveOpen((o) => !o)}
                  aria-expanded={waveOpen}
                >
                  <svg
                    className="wave-head-chev"
                    viewBox="0 0 10 10"
                    width="10"
                    height="10"
                    aria-hidden="true"
                  >
                    <path d="M3.5 2 7 5 3.5 8" fill="none" stroke="currentColor" strokeWidth="1.5" />
                  </svg>
                  Waveform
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
