// Flow orchestration in React state: synthesize, then place & route and FSM-D analysis in parallel. Each
// run gets a request id; results of a run that a newer one replaced are dropped. The stages themselves are
// in designFlow.ts.
import { useCallback, useRef, useState } from 'react'
import type { AnalysisResult, EngineTool, PnrResult, SynthError } from '../../shared/types.ts'
import {
  analysisStage,
  errorMessage,
  pnrStage,
  synthStage,
  type AnalysisState,
  type Chip,
  type Design,
  type FlowInfo,
  type PnrState,
} from './designFlow.ts'
import type { FlowRequest } from './flows.ts'
import type { ShareFrontend } from './shareLink.ts'
import type { Timeline } from './timeline.ts'
import type { TimelineApi } from './useTimeline.ts'
import { useLatest } from './useLatest.ts'

export interface DesignFlowOptions {
  timeline: Pick<TimelineApi, 'tlRef' | 'refresh' | 'replace' | 'setRunning'>
  /** A real tool run finished, so that tool is downloaded (for the download status). */
  markReady: (t: EngineTool) => void
  /** A new design replaced the old one (already the current timeline): reset what referred to the old. */
  onDesign: (design: Design, tl: Timeline) => void
}

export interface DesignFlowApi {
  /** Synthesis in progress. */
  busy: boolean
  /** Synthesis and simulator errors (P&R and FSM-D failures are in `pnr` / `analysis`). */
  errors: SynthError[]
  setErrors: (errors: SynthError[]) => void
  /** Tool logs of the latest run, all flows. */
  log: string
  synthInfo: FlowInfo
  design: Design | null
  chip: Chip | null
  pnr: PnrState
  analysis: AnalysisState
  /** Synthesize `src`; true when a new design is shown. P&R and analysis continue in the background. */
  runSynth: (src: string, req: FlowRequest) => Promise<boolean>
}

export function useDesignFlow(opts: DesignFlowOptions): DesignFlowApi {
  const o = useLatest(opts)
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<SynthError[]>([])
  const [log, setLog] = useState('')
  const [synthInfo, setSynthInfo] = useState<FlowInfo>({ warnings: [] })
  const [design, setDesign] = useState<Design | null>(null)
  const [chip, setChip] = useState<Chip | null>(null)
  const [pnr, setPnr] = useState<PnrState>({ status: 'idle' })
  const [analysis, setAnalysis] = useState<AnalysisState>({ status: 'idle' })
  const requestId = useRef(0)

  /** Place & route after a successful synthesis; the iCE40 sim then catches up on any user actions. */
  const runPnr = useCallback(
    async (src: string, top: string, frontend: ShareFrontend, id: number, pre?: PnrResult) => {
      setPnr({ status: 'running' })
      try {
        const r = await pnrStage(src, top, frontend, pre)
        if (id !== requestId.current) return
        if (!pre) o.current.markReady('nextpnr')
        setLog((l) => `${l}\n\n===== iCE40 place & route =====\n${r.log}`)
        if (!r.chip) return setPnr(r.state)
        const { tlRef, refresh } = o.current.timeline
        if (r.chip.sim) tlRef.current?.attachIce(r.chip.sim, { background: true })
        setChip(r.chip)
        setPnr(r.state)
        refresh()
      } catch (e) {
        if (id === requestId.current) setPnr({ status: 'failed', errors: [{ message: errorMessage(e) }] })
      }
    },
    [o],
  )

  /** Word-level FSM-D analysis after a successful synthesis; failures only affect the FSM-D tab. */
  const runAnalysis = useCallback(
    async (src: string, top: string, frontend: ShareFrontend, id: number, pre?: AnalysisResult) => {
      setAnalysis({ status: 'running' })
      try {
        const r = await analysisStage(src, top, frontend, pre)
        if (id !== requestId.current) return
        setLog((l) => `${l}\n\n===== FSM-D analysis =====\n${r.log}`)
        setAnalysis(r.state)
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
      o.current.timeline.setRunning(false)
      setPnr((p) => (p.status === 'failed' ? { status: 'idle' } : p))
      try {
        const r = await synthStage(src, req)
        if (id !== requestId.current) return false
        const { markReady, timeline, onDesign } = o.current
        if (r.ranTool) markReady('yosys')
        setLog(r.log)
        setSynthInfo(r.info)
        if (!r.ok) {
          setErrors(r.errors)
          return false
        }
        timeline.replace(r.timeline)
        onDesign(r.design, r.timeline)
        setErrors([])
        setDesign(r.design)
        setChip(null)
        timeline.refresh()
        void runPnr(src, r.design.top, req.frontend, id, r.pre?.pnr)
        void runAnalysis(src, r.design.top, req.frontend, id, r.pre?.analysis)
        return true
      } catch (e) {
        if (id === requestId.current) setErrors([{ message: `Synthesis crashed: ${errorMessage(e)}` }])
        return false
      } finally {
        if (id === requestId.current) setBusy(false)
      }
    },
    [o, runPnr, runAnalysis],
  )

  return { busy, errors, setErrors, log, synthInfo, design, chip, pnr, analysis, runSynth }
}
