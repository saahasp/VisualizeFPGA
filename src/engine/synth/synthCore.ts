// Pure synthesis core: runs Yosys (WASM) and turns its output into a SynthResult.
// No DOM/worker APIs, so it runs both in Node (tests) and inside the Web Worker.
import { Exit, runYosys } from '@yowasp/yosys'
import type { SynthError, SynthProgress, SynthResult, YosysNetlist } from '../../shared/types.ts'
import { buildYosysScript, isAllowedCell, YOSYS_INPUT_FILE, YOSYS_OUTPUT_FILE } from '../../shared/yosys.ts'

/** Yosys writes its full log here (in its virtual filesystem). */
const LOG_FILE = 'yosys.log'

/**
 * Metadata-only cells Yosys may leave behind (`$scopeinfo` records the pre-flatten hierarchy).
 * They have no connections and no logic, so they are dropped from the netlist.
 */
const IGNORED_CELLS = new Set(['$scopeinfo'])

export interface SynthCoreOptions {
  onProgress?: SynthProgress
}

const ANSI_RE = new RegExp(String.fromCharCode(27) + '\\[[0-9;]*[A-Za-z]', 'g')

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '')
}

/** Extract `ERROR:` messages (with `design.sv:<line>:` locations) from ANSI-stripped Yosys output. */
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
  return errors
}

function isTrue(attr: string | undefined): boolean {
  return attr !== undefined && /1/.test(attr)
}

/** Pick the top module: the requested one, else the one with attribute `top`, else the only one. */
export function findTop(netlist: YosysNetlist, top?: string): string | undefined {
  if (top !== undefined) return top in netlist.modules ? top : undefined
  const names = Object.keys(netlist.modules)
  return (
    names.find((n) => isTrue(netlist.modules[n].attributes?.top)) ??
    (names.length === 1 ? names[0] : undefined)
  )
}

/** Drop metadata cells and report any cell outside ALLOWED_CELLS. */
function checkCells(netlist: YosysNetlist): SynthError[] {
  const errors: SynthError[] = []
  for (const [modName, mod] of Object.entries(netlist.modules)) {
    for (const [cellName, cell] of Object.entries(mod.cells)) {
      const type = cell.type as string
      if (IGNORED_CELLS.has(type)) {
        delete mod.cells[cellName]
      } else if (!isAllowedCell(type)) {
        errors.push({
          message:
            `Unsupported cell type ${type} (cell "${cellName}" in module ${modName}). ` +
            'Only simple gates and positive-edge flip-flops are supported (no latches or memories).',
        })
      }
    }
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

/**
 * Synthesize `source` with the canonical Yosys script. Never throws for user errors (syntax errors,
 * unsupported constructs, disallowed cells): those return ok:false. Throws only if Yosys fails to load.
 */
export async function synthCore(
  source: string,
  top?: string,
  opts: SynthCoreOptions = {},
): Promise<SynthResult> {
  const stderr = decoder()
  const stdout = decoder()
  // `-q -l <file>`: the full log goes to a file. Without -q, ABC's console output crashes the
  // WASM build (WebAssembly.Exception) on any design with logic. Errors still go to stderr.
  const args = ['-q', '-l', LOG_FILE, '-p', buildYosysScript(top)]
  const files = { [YOSYS_INPUT_FILE]: source }
  const onProgress = opts.onProgress
  let out: Record<string, unknown>
  try {
    out = (await runYosys(args, files, {
      stdout: stdout.push,
      stderr: stderr.push,
      fetchProgress: onProgress ? (e) => onProgress(e.doneLength, e.totalLength) : undefined,
    })) as Record<string, unknown>
  } catch (e) {
    const errText = stripAnsi(stderr.text())
    if (e instanceof Exit) {
      const fileLog = e.files?.[LOG_FILE]
      const log = typeof fileLog === 'string' ? stripAnsi(fileLog) : errText
      const errors = parseErrors(errText)
      if (errors.length === 0) errors.push(...parseErrors(log))
      if (errors.length === 0) errors.push({ message: `Yosys exited with status ${e.code}` })
      return { ok: false, errors, log }
    }
    if (typeof WebAssembly !== 'undefined' && e instanceof WebAssembly.Exception) {
      return {
        ok: false,
        errors: [
          ...parseErrors(errText),
          { message: 'Yosys crashed internally while synthesizing this design.' },
        ],
        log: errText,
      }
    }
    throw e
  }

  const fileLog = out[LOG_FILE]
  const log = stripAnsi((typeof fileLog === 'string' ? fileLog : '') + stdout.text() + stderr.text())
  const json = out[YOSYS_OUTPUT_FILE]
  if (typeof json !== 'string') {
    return { ok: false, errors: [{ message: `Yosys produced no ${YOSYS_OUTPUT_FILE}` }], log }
  }
  const netlist = JSON.parse(json) as YosysNetlist
  const topName = findTop(netlist, top)
  if (topName === undefined) {
    const msg = top ? `Top module "${top}" not found in netlist` : 'Could not determine the top module'
    return { ok: false, errors: [{ message: msg }], log }
  }
  const cellErrors = checkCells(netlist)
  if (cellErrors.length > 0) return { ok: false, errors: cellErrors, log }
  return { ok: true, netlist, top: topName, log }
}
