// Run a YoWASP tool (Yosys, nextpnr) and turn every user-level failure into SynthError[].
// Pure (no DOM/worker APIs): used by synthCore and pnrCore in Node and in the worker.
import type { Command } from '@yowasp/yosys'
import type { SynthError, SynthProgress } from '../../shared/types.ts'
import { YOSYS_INPUT_FILE } from '../../shared/yosys.ts'

const ANSI_RE = new RegExp(String.fromCharCode(27) + '\\[[0-9;]*[A-Za-z]', 'g')

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '')
}

/** Extract `ERROR:` messages (with `design.sv:<line>:` locations) from ANSI-stripped tool output. */
export function parseErrors(text: string): SynthError[] {
  const errors: SynthError[] = []
  const seen = new Set<string>()
  for (const raw of text.split('\n')) {
    const idx = raw.indexOf('ERROR:')
    if (idx < 0) continue
    const message = raw.slice(idx + 'ERROR:'.length).trim()
    const loc = /([^\s:]+):(\d+)(?:\.\d+(?:-\d+\.\d+)?)?:\s*$/.exec(raw.slice(0, idx))
    const line = loc && loc[1] === YOSYS_INPUT_FILE ? Number(loc[2]) : undefined
    const key = `${line ?? ''}:${message}`
    if (seen.has(key)) continue
    seen.add(key)
    errors.push(line === undefined ? { message } : { message, line })
  }
  // slang ends with a line-less "Design elaboration failed; see full log" after the real errors.
  if (errors.some((e) => e.line !== undefined)) {
    return errors.filter((e) => e.line !== undefined || !/^Design elaboration failed/.test(e.message))
  }
  return errors
}

function decoder(): { push: (bytes: Uint8Array | null) => void; text: () => string } {
  const dec = new TextDecoder()
  let out = ''
  return {
    push: (bytes) => {
      out += bytes ? dec.decode(bytes, { stream: true }) : dec.decode()
    },
    text: () => out,
  }
}

/** YoWASP's `Exit` (each package bundles its own class, so match by shape). */
function isExit(e: unknown): e is Error & { code: number; files?: Record<string, unknown> } {
  return e instanceof Error && typeof (e as { code?: unknown }).code === 'number'
}

export interface ToolRun {
  /** Display name for messages, e.g. "Yosys". */
  name: string
  run: Command
  args: string[]
  files: Record<string, string>
  /** Virtual file the tool writes its full log to (e.g. Yosys `-l`); else the log is stdout+stderr. */
  logFile?: string
  onProgress?: SynthProgress
}

export type ToolResult =
  { ok: true; files: Record<string, unknown>; log: string } | { ok: false; errors: SynthError[]; log: string }

/** Never throws for user errors (non-zero exit, internal crash). Throws only if the tool fails to load. */
export async function runTool(spec: ToolRun): Promise<ToolResult> {
  const stdout = decoder()
  const stderr = decoder()
  const { onProgress, logFile } = spec
  const fileLog = (files: Record<string, unknown> | undefined) => {
    const f = logFile ? files?.[logFile] : undefined
    return typeof f === 'string' ? f : undefined
  }
  try {
    const files = (await spec.run(spec.args, spec.files, {
      stdout: stdout.push,
      stderr: stderr.push,
      fetchProgress: onProgress ? (e) => onProgress(e.doneLength, e.totalLength) : undefined,
    })) as Record<string, unknown>
    return { ok: true, files, log: stripAnsi((fileLog(files) ?? '') + stdout.text() + stderr.text()) }
  } catch (e) {
    const errText = stripAnsi(stderr.text())
    if (isExit(e)) {
      const log = stripAnsi(fileLog(e.files) ?? stdout.text() + stderr.text())
      const errors = parseErrors(errText)
      if (errors.length === 0) errors.push(...parseErrors(log))
      if (errors.length === 0) errors.push({ message: `${spec.name} exited with status ${e.code}` })
      return { ok: false, errors, log }
    }
    if (typeof WebAssembly !== 'undefined' && e instanceof WebAssembly.Exception) {
      return {
        ok: false,
        errors: [...parseErrors(errText), { message: `${spec.name} crashed internally on this design.` }],
        log: stripAnsi(stdout.text()) + errText,
      }
    }
    throw e
  }
}
