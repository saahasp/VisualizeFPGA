// Persist YoWASP's .wasm/.tar downloads in Cache Storage (Yosys ~18 MB + nextpnr ~6 MB sent
// gzip-compressed; ~85 + ~20 MB unpacked) so later visits skip them.
// MUST be imported before @yowasp/yosys: the package captures globalThis.fetch when it loads.
// Production only: built asset URLs are content-hashed, so a URL never changes meaning.
// (Dev URLs are not hashed, so caching them could serve stale files.)
const CACHE_NAME = 'yowasp-assets-v1'
const ASSET_RE = /\.(wasm|tar)(\?|$)/

/** "/assets/yosys.core-C9WrZ5CG.wasm" -> "/assets/yosys.core.wasm" (hash dropped). */
function stem(url: string): string {
  return new URL(url).pathname.replace(/-[\w-]{8}(\.\w+)$/, '$1')
}

if (!import.meta.env.DEV && typeof caches !== 'undefined') {
  const realFetch = globalThis.fetch.bind(globalThis)
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!ASSET_RE.test(url)) return realFetch(input, init)
    try {
      const cache = await caches.open(CACHE_NAME)
      const hit = await cache.match(url)
      if (hit) return hit
      const resp = await realFetch(input, init)
      if (resp.ok) {
        void cache
          .put(url, resp.clone())
          .then(async () => {
            // Drop older builds of the same file.
            for (const req of await cache.keys())
              if (req.url !== url && stem(req.url) === stem(url)) await cache.delete(req)
          })
          .catch(() => {})
      }
      return resp
    } catch {
      return realFetch(input, init)
    }
  }
}
