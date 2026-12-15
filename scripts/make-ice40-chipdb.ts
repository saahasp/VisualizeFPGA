// Build public/nextpnr/ice40-1k.tar: YoWASP's nextpnr resource archive cut down to the HX1K chip
// database only (17.9 MB instead of 233 MB for every iCE40 device). The engine's worker serves this
// file in place of nextpnr-ice40-resources.0.tar and empty bodies for .1-.4 (see SPEC.md §Phase 3a).
// Runs automatically before dev/build/test; no-op when the output is newer than the package.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'

const GEN = 'node_modules/@yowasp/nextpnr-ice40/gen'
const OUT = 'public/nextpnr/ice40-1k.tar'
const KEEP = new Set(['ice40', 'ice40/chipdb-1k.bin'])

const pkg = `${GEN}/../package.json`
if (existsSync(OUT) && statSync(OUT).mtimeMs > statSync(pkg).mtimeMs) process.exit(0)

// The package splits one tar archive into 5 chunks; concatenating them restores it.
const all = Buffer.concat([0, 1, 2, 3, 4].map((i) => readFileSync(`${GEN}/nextpnr-ice40-resources.${i}.tar`)))
const field = (o: number, len: number) =>
  all
    .subarray(o, o + len)
    .toString('latin1')
    .replace(/\0.*$/s, '')
    .trim()

// Copy matching entries byte-for-byte. (Don't re-tar: YoWASP's parser rejects "dir/" names.)
const kept: Buffer[] = []
for (let o = 0; o < all.length && all[o] !== 0;) {
  const name = field(o, 100)
  const size = parseInt(field(o + 124, 12) || '0', 8)
  const len = 512 + Math.ceil(size / 512) * 512
  if (KEEP.has(name)) kept.push(all.subarray(o, o + len))
  o += len
}
if (kept.length !== KEEP.size) throw new Error(`expected ${[...KEEP].join(', ')} in nextpnr resources`)

mkdirSync('public/nextpnr', { recursive: true })
writeFileSync(OUT, Buffer.concat([...kept, Buffer.alloc(1024)]))
console.log(`wrote ${OUT}`)
