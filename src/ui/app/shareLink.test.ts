import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import { decodeShareHash, encodeShareHash, exampleHash, fromBase64Url, toBase64Url } from './shareLink.ts'

describe('share links', () => {
  it('round-trips a source with all fields', async () => {
    const p = { src: EXAMPLES[0].source, top: 'and_gate', view: 'fsmd' as const, frontend: 'slang' as const }
    const h = await encodeShareHash(p)
    expect(h).toMatch(/^#v1\/[A-Za-z0-9_-]+$/)
    expect(await decodeShareHash(h)).toEqual({ kind: 'source', ...p })
  })

  it('round-trips collapsed instances (sorted) and drops bad entries', async () => {
    const src = EXAMPLES.find((e) => e.name === 'ripple_adder4')!.source
    const h = await encodeShareHash({ src, collapsed: ['bit_slice[2].u_fa', 'bit_slice[0].u_fa'] })
    expect(await decodeShareHash(h)).toEqual({
      kind: 'source',
      src,
      collapsed: ['bit_slice[0].u_fa', 'bit_slice[2].u_fa'],
    })
    expect(await decodeShareHash(await encodeShareHash({ src, collapsed: [] }))).toEqual({
      kind: 'source',
      src,
    })
    const raw = new TextEncoder().encode(JSON.stringify({ src, collapsed: ['u', 3, '', null] }))
    const out = new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))
    const hash = `#v1/${toBase64Url(new Uint8Array(await new Response(out).arrayBuffer()))}`
    expect(await decodeShareHash(hash)).toEqual({ kind: 'source', src, collapsed: ['u'] })
  })

  it('round-trips unicode (comments in other scripts, emoji)', async () => {
    const src = '// Größe — 日本語 — 🚦\nmodule m(input a, output y); assign y = a; endmodule\n'
    expect(await decodeShareHash(await encodeShareHash({ src }))).toEqual({ kind: 'source', src })
  })

  it('round-trips a long source and compresses it', async () => {
    const src = EXAMPLES.map((e) => e.source)
      .join('\n')
      .repeat(20)
    const h = await encodeShareHash({ src, view: 'gates' })
    expect(h.length).toBeLessThan(src.length / 4)
    expect(await decodeShareHash(h)).toEqual({ kind: 'source', src, view: 'gates' })
  })

  it('decodes #example= links', async () => {
    expect(await decodeShareHash(exampleHash('gcd'))).toEqual({ kind: 'example', name: 'gcd' })
    expect(await decodeShareHash('example=sv_alu')).toEqual({ kind: 'example', name: 'sv_alu' })
  })

  it('returns null for corrupt or unknown input', async () => {
    const good = await encodeShareHash({ src: 'module m; endmodule' })
    const bad = [
      '',
      '#',
      '#v2/abc',
      '#nonsense',
      '#example=',
      '#example=%E0%A4%A',
      '#v1/',
      '#v1/!!!!',
      '#v1/A',
      '#v1/AAAAAAAA',
      good.slice(0, -6),
      `#v1/${toBase64Url(new TextEncoder().encode('not deflate'))}`,
    ]
    for (const h of bad) expect(await decodeShareHash(h), h).toBeNull()
  })

  it('rejects valid deflate that is not a share payload, and drops unknown fields', async () => {
    const enc = async (json: string) => {
      const s = new Blob([json]).stream().pipeThrough(new CompressionStream('deflate-raw'))
      return `#v1/${toBase64Url(new Uint8Array(await new Response(s).arrayBuffer()))}`
    }
    expect(await decodeShareHash(await enc('[1,2]'))).toBeNull()
    expect(await decodeShareHash(await enc('{"src":5}'))).toBeNull()
    expect(await decodeShareHash(await enc('{"src":"x","view":"3d","frontend":"vhdl","top":7}'))).toEqual({
      kind: 'source',
      src: 'x',
    })
  })

  it('base64url helpers', () => {
    const bytes = new Uint8Array([0, 250, 251, 252, 253, 254, 255])
    const s = toBase64Url(bytes)
    expect(s).not.toMatch(/[+/=]/)
    expect(fromBase64Url(s)).toEqual(bytes)
    expect(fromBase64Url('a+b')).toBeNull()
  })
})

describe('share links: testbench (Phase 9)', () => {
  it('round-trips tb; links without it still load', async () => {
    const src = EXAMPLES[0].source
    const tb = 'set a = 1\nset b = 1\ncheck y == 0 "broken on purpose"\n'
    expect(await decodeShareHash(await encodeShareHash({ src, tb }))).toEqual({ kind: 'source', src, tb })
    expect(await decodeShareHash(await encodeShareHash({ src }))).toEqual({ kind: 'source', src })
  })

  it('ignores a non-string tb', async () => {
    const json = JSON.stringify({ src: 'module m; endmodule', tb: 42 })
    const bytes = new Uint8Array(
      await new Response(
        new Blob([new TextEncoder().encode(json)]).stream().pipeThrough(new CompressionStream('deflate-raw')),
      ).arrayBuffer(),
    )
    expect(await decodeShareHash(`#v1/${toBase64Url(bytes)}`)).toEqual({
      kind: 'source',
      src: 'module m; endmodule',
    })
  })
})
