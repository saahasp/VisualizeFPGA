import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { EXAMPLES } from '../../shared/examples.ts'
import { Leds, VIRTUAL_LEDS_TITLE } from '../chip/BoardArt.tsx'
import { AdvancedMenu } from './AdvancedMenu.tsx'
import { focusKeyAction, isTypingTarget, type KeyLike } from './focusMode.ts'
import { TryThisCard } from './TryThisCard.tsx'
import {
  advanceTryThis,
  dismissTryThis,
  isTryThisDismissed,
  NO_PROGRESS,
  TRY_THIS_KEY,
  type KeyValueStore,
  type TryThisInput,
} from './tryThis.ts'

const key = (k: string, extra: Partial<KeyLike> = {}): KeyLike => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  target: { tagName: 'DIV', closest: () => null },
  ...extra,
})

describe('Focus mode shortcut', () => {
  it('toggles on f / F and exits on Escape only while focused', () => {
    expect(focusKeyAction(key('f'), false)).toBe('toggle')
    expect(focusKeyAction(key('F'), true)).toBe('toggle')
    expect(focusKeyAction(key('Escape'), true)).toBe('exit')
    expect(focusKeyAction(key('Escape'), false)).toBe(null)
    expect(focusKeyAction(key('g'), false)).toBe(null)
  })

  it('ignores modified, repeated and already-handled presses', () => {
    expect(focusKeyAction(key('f', { metaKey: true }), false)).toBe(null)
    expect(focusKeyAction(key('f', { ctrlKey: true }), false)).toBe(null)
    expect(focusKeyAction(key('f', { altKey: true }), false)).toBe(null)
    expect(focusKeyAction(key('f', { repeat: true }), false)).toBe(null)
    expect(focusKeyAction(key('Escape', { defaultPrevented: true }), true)).toBe(null)
  })

  it('ignores typing in inputs, selects, contenteditable and the Monaco editor', () => {
    expect(isTypingTarget({ tagName: 'input' })).toBe(true)
    expect(isTypingTarget({ tagName: 'TEXTAREA' })).toBe(true)
    expect(isTypingTarget({ tagName: 'SELECT' })).toBe(true)
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true)
    expect(
      isTypingTarget({ tagName: 'DIV', closest: (s: string) => (s === '.monaco-editor' ? {} : null) }),
    ).toBe(true)
    expect(isTypingTarget({ tagName: 'BUTTON', closest: () => null })).toBe(false)
    expect(isTypingTarget(null)).toBe(false)
    expect(focusKeyAction(key('f', { target: { tagName: 'TEXTAREA' } }), false)).toBe(null)
  })
})

describe('Try this guide', () => {
  const at = (x: Partial<TryThisInput>): TryThisInput => ({
    ran: false,
    past: false,
    count: 0,
    cycle: 0,
    ...x,
  })
  const run = (inputs: TryThisInput[]) => inputs.reduce(advanceTryThis, NO_PROGRESS)

  it('checks the three steps in order: run tests, rewind to count 15, step to 0', () => {
    const p1 = run([at({}), at({ ran: true, count: 0, cycle: 18 })])
    expect([p1.ran, p1.rewound, p1.wrapped]).toEqual([true, false, false])
    const p2 = advanceTryThis(p1, at({ ran: true, past: true, count: 15, cycle: 16 }))
    expect([p2.ran, p2.rewound, p2.wrapped]).toEqual([true, true, false])
    const p3 = advanceTryThis(p2, at({ ran: true, count: 0, cycle: 17 }))
    expect([p3.ran, p3.rewound, p3.wrapped]).toEqual([true, true, true])
  })

  it('does not count "Back to live" (cycle 16 → 18) as a step', () => {
    const p = run([
      at({ ran: true, count: 0, cycle: 18 }),
      at({ ran: true, past: true, count: 15, cycle: 16 }),
      at({ ran: true, count: 0, cycle: 18 }),
    ])
    expect(p.wrapped).toBe(false)
  })

  it('does not skip ahead: a wrap before running the tests checks nothing', () => {
    const p = run([at({ count: 15, cycle: 15 }), at({ count: 0, cycle: 16 })])
    expect([p.ran, p.rewound, p.wrapped]).toEqual([false, false, false])
  })

  it('matches the counter example: line 8 checks count == 15', () => {
    const tb = EXAMPLES.find((e) => e.name === 'counter4')!.testbench.split('\n')
    expect(tb[7]).toMatch(/check count == 15/)
    expect(tb[8]).toMatch(/check count == 0/)
  })

  it('remembers dismissal in storage', () => {
    const data = new Map<string, string>()
    const store: KeyValueStore = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
    }
    expect(isTryThisDismissed(store)).toBe(false)
    dismissTryThis(store)
    expect(data.get(TRY_THIS_KEY)).toBe('1')
    expect(isTryThisDismissed(store)).toBe(true)
    const broken: KeyValueStore = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
    }
    expect(isTryThisDismissed(broken)).toBe(false)
    expect(() => dismissTryThis(broken)).not.toThrow()
  })

  it('renders the three steps with a dismiss button', () => {
    const html = renderToStaticMarkup(
      <TryThisCard input={{ ran: false, past: false, count: 0, cycle: 0 }} onDismiss={() => {}} />,
    )
    expect(html).toContain('Run tests')
    expect(html).toContain('line 8')
    expect(html).toContain('Step once')
    expect(html).toContain('aria-label="Dismiss the guide"')
  })
})

describe('Advanced menu', () => {
  it('renders closed as a single toolbar button', () => {
    const html = renderToStaticMarkup(
      <AdvancedMenu
        parser="auto"
        parserOptions={[{ value: 'auto', label: 'Auto' }]}
        onParserChange={() => {}}
        tools={[]}
        toolsTitle=""
      />,
    )
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('<select')
  })
})

describe('Board LEDs (finding 7)', () => {
  it('labels the LEDs as virtual probes with automatic pin placement', () => {
    const html = renderToStaticMarkup(
      <svg>
        <Leds leds={[{ label: 'count[0]', value: 1 }]} />
      </svg>,
    )
    expect(html).toContain('Virtual LEDs')
    expect(html).toContain('automatic pin placement')
    expect(html).toContain('<title>')
    expect(VIRTUAL_LEDS_TITLE).toMatch(/not necessarily connected/)
  })
})
