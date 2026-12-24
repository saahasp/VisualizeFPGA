import { deflateRawSync } from 'node:zlib'
import { expect, type Page } from '@playwright/test'

/** `#v1/` share hash: base64url(deflate-raw(UTF-8 JSON)), as in src/ui/app/shareLink.ts. */
export function shareHash(payload: { src: string; tb?: string }): string {
  const bytes = deflateRawSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 9 })
  return `#v1/${bytes.toString('base64url')}`
}

/** Collects console errors and uncaught exceptions; call `expect(errors).toEqual([])` at the end. */
export function collectErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`)
  })
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  return errors
}

/** The gate diagram has rendered (an SVG with drawn content). */
export async function expectDiagram(page: Page): Promise<void> {
  const svg = page.locator('svg.cv-svg')
  await expect(svg).toBeVisible()
  await expect.poll(() => svg.locator('rect, path').count()).toBeGreaterThan(3)
}

/** The value text of an output port in the I/O bar, e.g. "4'b0011". */
export function outputValue(page: Page, port: string) {
  return page
    .locator('.io-port')
    .filter({ has: page.locator('.io-name', { hasText: new RegExp(`^${port}$`) }) })
    .locator('code')
}

/**
 * The "Parsed by" badge (text = parser used; tooltip says if results were precomputed). It lives in the
 * Advanced popover, so this opens the popover first.
 */
export async function parserBadge(page: Page) {
  const button = page.getByRole('button', { name: 'Advanced settings' })
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click()
  return page.getByRole('dialog', { name: 'Advanced settings' }).getByTitle(/^Parsed by/)
}

/**
 * Clicks "Run tests" and waits for "Gate: 6 passed · FPGA: 6 passed" (the FPGA side may still be pending
 * while placement runs) with no failing check.
 */
export async function runTestsAndExpectPass(page: Page, timeout = 60_000): Promise<void> {
  await page.getByRole('button', { name: /Run tests/ }).click()
  const gate = page.getByText(/^Gate: \d+ passed\b/)
  await expect(gate).toBeVisible({ timeout })
  await expect(gate).not.toContainText(/fail/i)
  const fpga = page.getByText(/^FPGA: \d+ passed\b/)
  await expect(fpga).toBeVisible({ timeout })
  await expect(fpga).not.toContainText(/fail/i)
  await expect(page.getByRole('button', { name: /^✗/ })).toHaveCount(0)
}
