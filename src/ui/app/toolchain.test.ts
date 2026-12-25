import { describe, expect, it } from 'vitest'
import { downloadPct, toolStatusRows } from './toolchain.ts'

describe('tool status rows', () => {
  it('shows nextpnr only once Yosys is ready', () => {
    expect(toolStatusRows({ yosys: { state: 'idle' }, nextpnr: { state: 'idle' } })).toEqual([])
    expect(
      toolStatusRows({ yosys: { state: 'downloading', pct: 42 }, nextpnr: { state: 'downloading', pct: 3 } }),
    ).toEqual([{ t: 'yosys', state: 'downloading', text: 'Synthesizer: downloading 42%' }])
    expect(
      toolStatusRows({ yosys: { state: 'ready' }, nextpnr: { state: 'downloading', pct: 100 } }).map(
        (r) => r.text,
      ),
    ).toEqual(['Synthesizer: ready', 'FPGA tools: starting…'])
    expect(toolStatusRows({ yosys: { state: 'ready' }, nextpnr: { state: 'failed' } })[1].text).toBe(
      'FPGA tools: download failed (retries on next run)',
    )
  })

  it('download percentage', () => {
    expect(downloadPct(0, 0)).toBe(0)
    expect(downloadPct(1, 3)).toBe(33)
    expect(downloadPct(3, 3)).toBe(100)
  })
})
