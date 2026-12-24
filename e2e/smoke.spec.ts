import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import {
  collectErrors,
  expectDiagram,
  outputValue,
  parserBadge,
  runTestsAndExpectPass,
  shareHash,
} from './helpers.ts'

const example = (file: string) => readFileSync(new URL(`../examples/${file}`, import.meta.url), 'utf8')

test.describe('counter4 example', () => {
  test('loads and renders the gate diagram without console errors', async ({ page }) => {
    const errors = collectErrors(page)
    await page.goto('./#example=counter4')
    await expect(page.getByRole('combobox', { name: 'Example design' })).toHaveValue('counter4')
    await expectDiagram(page)
    await expect(await parserBadge(page)).toHaveAttribute('title', /precomputed/i)
    expect(errors).toEqual([])
  })

  test('Run tests passes', async ({ page }) => {
    await page.goto('./#example=counter4')
    await expectDiagram(page)
    await runTestsAndExpectPass(page)
  })

  test('Step changes the count output', async ({ page }) => {
    await page.goto('./#example=counter4')
    await expectDiagram(page)
    const step = page.getByRole('button', { name: 'Step', exact: true })
    const count = outputValue(page, 'count')
    await step.click()
    await expect(count).toHaveText(/^4'b[01]{4}$/)
    const before = await count.textContent()
    await step.click()
    await expect(count).not.toHaveText(before!)
  })

  test('FPGA view shows the placed design', async ({ page }) => {
    await page.goto('./#example=counter4')
    await expectDiagram(page)
    await page.getByRole('tab', { name: /FPGA/ }).click()
    await expect(page.locator('svg.ch-svg')).toBeVisible()
    // One cell-count label per used logic tile.
    await expect.poll(() => page.locator('svg.ch-svg .ch-count').count()).toBeGreaterThan(0)
  })
})

test('an edited design from a share link runs real Yosys and renders', async ({ page }) => {
  const errors = collectErrors(page)
  const src = `${example('counter4.sv')}\n// edited by the e2e smoke test\n`
  await page.goto(`./${shareHash({ src, tb: example('counter4.tb') })}`)
  const badge = await parserBadge(page)
  await expect(badge).toHaveText('slang', { timeout: 180_000 })
  await expect(badge).not.toHaveAttribute('title', /precomputed/i)
  await expectDiagram(page)
  await runTestsAndExpectPass(page, 120_000)
  expect(errors).toEqual([])
})
