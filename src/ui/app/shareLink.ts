// Shareable links (SPEC Phase 5): `#example=<name>` or `#v1/<base64url(deflate-raw(UTF-8 JSON))>`.
// Pure: no DOM access besides the standard CompressionStream / TextEncoder APIs.

export type ShareView = 'gates' | 'fpga' | 'fsmd'
export type ShareFrontend = 'auto' | 'slang' | 'verilog'

export interface SharePayload {
  src: string
  top?: string
  view?: ShareView
  frontend?: ShareFrontend
  /** Collapsed instance paths in the gate view (Phase 6). */
  collapsed?: string[]
  /** Phase 9: testbench text, only when it differs from the design's default testbench. */
  tb?: string
}

export type ShareTarget = { kind: 'example'; name: string } | ({ kind: 'source' } & SharePayload)

const VIEWS: readonly string[] = ['gates', 'fpga', 'fsmd']
const FRONTENDS: readonly string[] = ['auto', 'slang', 'verilog']

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(stream)
  return new Uint8Array(await new Response(out).arrayBuffer())
}

export function toBase64Url(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** null if `s` isn't valid base64url. */
export function fromBase64Url(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) return null
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)
  try {
    const bin = atob(b64)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

/** The `#…` hash (with the leading '#') for a source design. Only known optional fields are kept. */
export async function encodeShareHash(p: SharePayload): Promise<string> {
  const json: SharePayload = { src: p.src }
  if (p.top) json.top = p.top
  if (p.view) json.view = p.view
  if (p.frontend) json.frontend = p.frontend
  if (p.collapsed?.length) json.collapsed = [...p.collapsed].sort()
  if (p.tb !== undefined) json.tb = p.tb
  const bytes = await pipe(
    new TextEncoder().encode(JSON.stringify(json)),
    new CompressionStream('deflate-raw'),
  )
  return `#v1/${toBase64Url(bytes)}`
}

export function exampleHash(name: string): string {
  return `#example=${encodeURIComponent(name)}`
}

/** Parse a location hash (with or without '#'). Anything unknown, empty or corrupt → null. */
export async function decodeShareHash(hash: string): Promise<ShareTarget | null> {
  const h = hash.startsWith('#') ? hash.slice(1) : hash
  if (h.startsWith('example=')) {
    let name: string
    try {
      name = decodeURIComponent(h.slice('example='.length))
    } catch {
      return null
    }
    return name ? { kind: 'example', name } : null
  }
  if (!h.startsWith('v1/')) return null
  const bytes = fromBase64Url(h.slice(3))
  if (!bytes || !bytes.length) return null
  let obj: unknown
  try {
    const raw = await pipe(bytes, new DecompressionStream('deflate-raw'))
    obj = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
  } catch {
    return null
  }
  if (typeof obj !== 'object' || obj === null) return null
  const o = obj as Record<string, unknown>
  if (typeof o.src !== 'string') return null
  const out: ShareTarget = { kind: 'source', src: o.src }
  if (typeof o.top === 'string' && o.top) out.top = o.top
  if (typeof o.view === 'string' && VIEWS.includes(o.view)) out.view = o.view as ShareView
  if (typeof o.frontend === 'string' && FRONTENDS.includes(o.frontend))
    out.frontend = o.frontend as ShareFrontend
  if (Array.isArray(o.collapsed)) {
    const c = o.collapsed.filter((x): x is string => typeof x === 'string' && x !== '')
    if (c.length) out.collapsed = c
  }
  if (typeof o.tb === 'string') out.tb = o.tb
  return out
}
