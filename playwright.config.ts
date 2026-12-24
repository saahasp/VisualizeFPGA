import { defineConfig, devices } from '@playwright/test'

// Browser smoke tests (e2e/). `npm run e2e` checks a production build served under the GitHub Pages base path;
// `npm run e2e:dev` checks the Vite dev server (dev-only bundling breakage, e.g. YoWASP pre-bundling).
const dev = !!process.env.E2E_DEV
const port = dev ? 5193 : 4183
const base = dev ? '/' : '/VisualizeFPGA/'

export default defineConfig({
  testDir: 'e2e',
  // WASM (Yosys, nextpnr) cold starts are slow, especially on CI runners.
  timeout: 240_000,
  expect: { timeout: 60_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : undefined,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${port}${base}`,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    // e2e builds first (see package.json); e2e:dev builds the chipdb first.
    command: dev
      ? `npx vite --port ${port} --strictPort`
      : `npx vite preview --base ${base} --port ${port} --strictPort`,
    url: `http://localhost:${port}${base}`,
    // Never reuse: another worktree's server on the same port would test the wrong code.
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
