import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import type { HierarchyNode, TraceSignal } from '../../shared/types.ts'
import { waveRows } from './groups.ts'

const sig = (name: string): TraceSignal => ({ name, width: 1, kind: 'internal', bits: [2] })
const ripple = EXAMPLES.find((e) => e.name === 'ripple_adder4')!.hierarchy

describe('waveRows', () => {
  const signals = [
    'a',
    'bit_slice[0].u_fa.a',
    'b',
    'bit_slice[1].u_fa.a',
    'bit_slice[0].u_fa.sum',
    'sum',
  ].map(sig)
  const all = signals.map((_, i) => i)

  it('flat without a hierarchy', () => {
    expect(waveRows(signals, all, undefined, new Set()).map((r) => r.kind)).toEqual(Array(6).fill('signal'))
  })

  it('groups instance signals together under "path : module", relative labels', () => {
    const rows = waveRows(signals, all, ripple, new Set())
    expect(
      rows.map((r) => (r.kind === 'group' ? `[${r.title} ${r.count}]` : `${r.depth}:${r.label}`)),
    ).toEqual([
      '0:a',
      '[bit_slice[0].u_fa : fa 2]',
      '1:a',
      '1:sum',
      '0:b',
      '[bit_slice[1].u_fa : fa 1]',
      '1:a',
      '0:sum',
    ])
  })

  it('closed groups hide their signals; hidden signals are not counted', () => {
    const rows = waveRows(signals, [0, 1, 2, 3, 5], ripple, new Set(['bit_slice[0].u_fa']))
    expect(rows.map((r) => (r.kind === 'group' ? `[${r.path} ${r.open} ${r.count}]` : r.label))).toEqual([
      'a',
      '[bit_slice[0].u_fa false 1]',
      'b',
      '[bit_slice[1].u_fa true 1]',
      'a',
      'sum',
    ])
  })

  it('nests deeper instances, with titles relative to the parent', () => {
    const h: HierarchyNode = {
      path: '',
      label: 't',
      module: 't',
      cells: [],
      children: [
        {
          path: 'u',
          label: 'u',
          module: 'm',
          cells: [],
          children: [{ path: 'u.v', label: 'v', module: 'n', cells: [], children: [] }],
        },
      ],
    }
    const rows = waveRows(['u.x', 'u.v.y'].map(sig), [0, 1], h, new Set())
    expect(
      rows.map((r) => (r.kind === 'group' ? `${r.depth}[${r.title}]` : `${r.depth}:${r.label}`)),
    ).toEqual(['0[u : m]', '1:x', '1[v : n]', '2:y'])
  })

  it('interface nets in the top (sv_alu bus.wide) are not grouped', () => {
    const h = EXAMPLES.find((e) => e.name === 'sv_alu')!.hierarchy
    const rows = waveRows(['bus.wide', 'core.bus.wide', 'core.a'].map(sig), [0, 1, 2], h, new Set())
    expect(rows.map((r) => (r.kind === 'group' ? `[${r.title}]` : r.label))).toEqual([
      'bus.wide',
      '[core : alu_core]',
      'bus.wide',
      'a',
    ])
  })
})
