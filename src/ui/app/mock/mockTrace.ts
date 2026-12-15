// MOCK analysis + trace recorder — stand-ins for src/engine/analysis and src/engine/trace until Engineer A
// lands them. Delete this folder afterwards (see ../engine.ts).
import { EXAMPLES } from '../../../shared/examples.ts'
import type {
  AnalyzeDesignFn,
  Bit,
  CreateTraceRecorderFn,
  Logic,
  Trace,
  TraceSignal,
} from '../../../shared/types.ts'

const norm = (s: string) => s.replace(/\r\n/g, '\n').trim()

/** Returns the bundled analysis fixture for an unmodified example; ok:false otherwise. */
export const mockAnalyzeDesign: AnalyzeDesignFn = async (source, top) => {
  await new Promise((r) => setTimeout(r, 150))
  const ex = EXAMPLES.find((e) => norm(e.source) === norm(source) && (!top || top === e.name))
  if (ex) return { ok: true, analysis: ex.analysis, log: `[mock] using fixture analysis/${ex.name}.json` }
  const message =
    'Mock FSM-D analysis: only the unmodified bundled examples can be analyzed until the engine lands'
  return { ok: false, errors: [{ message }], log: message }
}

/** Every top-level port (declaration order), then every user-named wire. */
export const createMockTraceRecorder: CreateTraceRecorderFn = (sim, netlist, top, opts) => {
  const mod = netlist.modules[top]
  const max = opts?.maxSamples ?? 10_000
  const signals: TraceSignal[] = []
  for (const [name, p] of Object.entries(mod.ports))
    signals.push({
      name,
      width: p.bits.length,
      kind: p.direction === 'output' ? 'output' : 'input',
      bits: p.bits,
    })
  for (const [name, n] of Object.entries(mod.netnames))
    if (!n.hide_name && !(name in mod.ports))
      signals.push({ name, width: n.bits.length, kind: 'internal', bits: n.bits })

  let trace: Trace = { signals, samples: [] }
  const read = (b: Bit, v: ReadonlyMap<number, Logic>): Logic =>
    b === '0' ? 0 : b === '1' ? 1 : typeof b === 'number' ? (v.get(b) ?? 'x') : 'x'

  return {
    get trace() {
      return trace
    },
    sample() {
      const v = sim.getWireValues()
      const s = { cycle: sim.cycle, values: signals.map((sig) => sig.bits.map((b) => read(b, v))) }
      const samples = [...trace.samples, s]
      trace = { signals, samples: samples.length > max ? samples.slice(samples.length - max) : samples }
    },
    clear() {
      trace = { signals, samples: [] }
    },
    toVcd() {
      const ids = signals.map((_, i) => vcdId(i))
      const lines = [
        '$date today $end',
        '$version FPGA Visualizer (mock recorder) $end',
        '$timescale 1ns $end',
        `$scope module ${top} $end`,
        ...signals.map((s, i) => `$var wire ${s.width} ${ids[i]} ${s.name} $end`),
        '$upscope $end',
        '$enddefinitions $end',
      ]
      let prev: string[] = []
      trace.samples.forEach((smp, t) => {
        const cur = smp.values.map((v, i) =>
          signals[i].width === 1 ? String(v[0]) : `b${[...v].reverse().join('')} `,
        )
        const changes = cur.map((c, i) => (c !== prev[i] ? `${c}${ids[i]}` : null)).filter((c) => c !== null)
        if (t === 0 || changes.length) lines.push(`#${t}`, ...changes)
        prev = cur
      })
      return lines.join('\n') + '\n'
    },
  }
}

/** VCD identifier: printable ASCII 33..126, base 94. */
function vcdId(i: number): string {
  let s = ''
  do {
    s = String.fromCharCode(33 + (i % 94)) + s
    i = Math.floor(i / 94) - 1
  } while (i >= 0)
  return s
}
