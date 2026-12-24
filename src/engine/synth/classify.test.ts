import { describe, expect, it } from 'vitest'
import { classifyErrors, parseUtilisation } from './classify.ts'

const UTIL = [
  'Info: Device utilisation:',
  'Info: \t         ICESTORM_LC:    1536/   1280   120%',
  'Info: \t        ICESTORM_RAM:       0/     16     0%',
  'Info: \t               SB_IO:      96/     96   100%',
].join('\n')

describe('classifyErrors', () => {
  it('parses nextpnr utilisation', () => {
    expect(parseUtilisation(UTIL)).toEqual([
      { type: 'ICESTORM_LC', used: 1536, total: 1280 },
      { type: 'ICESTORM_RAM', used: 0, total: 16 },
      { type: 'SB_IO', used: 96, total: 96 },
    ])
  })

  it('nextpnr placement failure -> too-large with counts (the cryptic cell name is dropped)', () => {
    const raw = [
      {
        message:
          "Unable to place cell 'p_SB_LUT4_O_LC', no BELs remaining to implement cell type 'ICESTORM_LC'",
      },
    ]
    expect(classifyErrors(raw, 'nextpnr', UTIL)).toEqual([
      {
        kind: 'too-large',
        message: 'Design too large for the iCE40-HX1K: it needs 1536 logic cells (the chip has 1280).',
      },
    ])
    expect(classifyErrors(raw, 'nextpnr', '')[0].message).toBe(
      'Design too large for the iCE40-HX1K: it needs more logic cells than the chip has.',
    )
  })

  it('routing failure -> too-large', () => {
    expect(classifyErrors([{ message: 'Failed to route net foo' }], 'nextpnr', '')[0].kind).toBe('too-large')
  })

  it('other nextpnr errors stay unclassified', () => {
    expect(classifyErrors([{ message: 'something odd' }], 'nextpnr', '')).toEqual([
      { message: 'something odd' },
    ])
  })

  it('Yosys: latch -> unsupported-construct; anything else -> invalid-hdl; tool crashes unclassified', () => {
    const latch = classifyErrors(
      [
        {
          message:
            'FF l.$auto$ff.cc:337:slice$7 (type $_DLATCH_P_) cannot be legalized: D latches are not supported',
        },
      ],
      'yosys',
      '',
    )
    expect(latch).toHaveLength(1)
    expect(latch[0]).toMatchObject({
      kind: 'unsupported-construct',
      message: expect.stringMatching(/DLATCH/),
    })
    const check = classifyErrors(
      [{ message: "Found 1 problems in 'check -assert'." }],
      'yosys',
      'Warning: Cell l.$auto$ff.cc:337:slice$387 is a latch of type $_DLATCH_P_.',
    )
    expect(check[0].kind).toBe('unsupported-construct')
    expect(classifyErrors([{ message: "expected ';'", line: 2 }], 'yosys', '')).toEqual([
      { message: "expected ';'", line: 2, kind: 'invalid-hdl' },
    ])
    expect(
      classifyErrors([{ message: 'Yosys crashed internally on this design.' }], 'yosys', '')[0].kind,
    ).toBe(undefined)
  })
})
