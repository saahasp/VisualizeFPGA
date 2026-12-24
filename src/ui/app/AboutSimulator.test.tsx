import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ABOUT_ID, AboutSimulator } from './AboutSimulator.tsx'

describe('AboutSimulator', () => {
  const html = renderToStaticMarkup(<AboutSimulator />)

  it('is a popover opened by its toolbar button', () => {
    // HTML attribute names are case-insensitive; React may emit popoverTarget as written.
    expect(html.toLowerCase()).toContain(`popovertarget="${ABOUT_ID}"`)
    expect(html).toContain(`id="${ABOUT_ID}" popover="auto"`)
  })

  it('states the simulation-model limitations', () => {
    expect(html).toContain('Flip-flops start at 0')
    expect(html).toContain('folded into x')
    expect(html).toContain('FSM recoding')
    expect(html).toContain('this one placement on an iCE40 HX1K')
    expect(html).toContain('no pin constraints file')
  })
})
