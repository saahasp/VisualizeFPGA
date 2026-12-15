// Serve nextpnr-ice40 a slim chip database (HX1K only, ~18 MB) instead of YoWASP's 233 MB of resources.
// MUST be imported before @yowasp/nextpnr-ice40 loads: the package captures globalThis.fetch at load.
// Import it after cachedFetch.ts so the slim tar is persisted in Cache Storage too (production).
// See SPEC.md "Phase 3a — Browser download: slim chip database".

/** YoWASP's archive is split into nextpnr-ice40-resources.{0..4}.tar (hashed in production builds). */
const RESOURCE_RE = /nextpnr-ice40-resources\.(\d+)(?:-[\w-]+)?\.tar(?:[?#]|$)/

// Facts about the pinned @yowasp/nextpnr-ice40 (package.json); update together when upgrading.
// (The package's `exports` map doesn't expose its package.json, so the version can't be imported.)
const NEXTPNR_VERSION = '0.11.825'
// YoWASP reports totalLength = all .wasm modules + all five resource tars.
const YOWASP_TOTAL = 233_674_783
const FULL_TARS = 4 * 52_428_800 + 20_480_000
const SLIM_TAR_ESTIMATE = 17_890_304

/** Built by `npm run chipdb` into public/. Versioned so a package upgrade never reuses a stale cache entry. */
export function slimChipdbUrl(): string {
  return new URL(`${import.meta.env.BASE_URL}nextpnr/ice40-1k.tar?v=${NEXTPNR_VERSION}`, self.location.href)
    .href
}

let slimBytes: number | undefined

/** Convert YoWASP's (done, total) into real downloaded bytes. Unknown package version: pass through. */
export function realProgress(done: number, total: number): [number, number] {
  if (total !== YOWASP_TOTAL) return [done, total]
  const real = total - FULL_TARS + (slimBytes ?? SLIM_TAR_ESTIMATE)
  return [Math.min(done, real), real]
}

const innerFetch = globalThis.fetch.bind(globalThis)
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const m = RESOURCE_RE.exec(url)
  if (!m) return innerFetch(input, init)
  if (m[1] !== '0') {
    // Chunks 1-4 hold other devices' databases: hand YoWASP an empty body (it concatenates the chunks).
    return new Response(new Uint8Array(0), { headers: { 'content-type': 'application/x-tar' } })
  }
  const resp = await innerFetch(slimChipdbUrl(), init)
  if (!resp.ok) throw new Error(`Failed to load the iCE40 chip database (HTTP ${resp.status})`)
  const len = Number(resp.headers.get('content-length'))
  if (len > 0 && !resp.headers.get('content-encoding')) slimBytes = len
  return resp
}
