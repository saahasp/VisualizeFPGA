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

/** The "Parsed by" badge in the toolbar (text = parser used; tooltip says if results were precomputed). */
export function parserBadge(page: Page) {
  return page.getByTitle(/^Parsed by/)
}

/** Clicks "Run tests" and waits for a summary like "6 passed · 18 cycles" with no failing check. */
export async function runTestsAndExpectPass(page: Page, timeout = 60_000): Promise<void> {
  await page.getByRole('button', { name: /Run tests/ }).click()
  const summary = page.getByText(/^\d+ passed\b/)
  await expect(summary).toBeVisible({ timeout })
  await expect(summary).not.toContainText(/fail/i)
  await expect(page.getByRole('button', { name: /^✗/ })).toHaveCount(0)
}
