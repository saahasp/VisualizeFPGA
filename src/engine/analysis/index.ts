// Browser entry point: analyzeDesign() via the shared engine Web Worker (Yosys is loaded once there).
import type { AnalyzeDesignFn } from '../../shared/types.ts'
import { request } from '../synth/client.ts'

export const analyzeDesign: AnalyzeDesignFn = (source, top, opts) => request('analysis', source, top, opts)
