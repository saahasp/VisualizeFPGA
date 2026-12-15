/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/**
 * nextpnr-ice40 references 5 resource tars (~229 MB) via `new URL(..., import.meta.url)`, so Vite would
 * copy them into dist. We never fetch them: the worker's fetch wrapper (src/engine/pnr/slimChipdb.ts)
 * serves the slim HX1K chipdb instead. Rewrite the base so Vite doesn't emit the files; the URL keeps its
 * file name, which is what the wrapper matches on.
 */
function skipNextpnrResources(): Plugin {
  return {
    name: 'skip-nextpnr-resources',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('@yowasp/nextpnr-ice40') || !id.endsWith('bundle.js')) return
      return (
        code
          .replace(
            /new URL\("\.\/(nextpnr-ice40-resources\.\d+\.tar)", import\.meta\.url\)/g,
            'new URL("$1", "https://skipped.invalid/")',
          )
          // `new URL(\`./${name}\`, import.meta.url)` makes Vite glob (and emit) every file in gen/. Same URL.
          .replaceAll('new URL(`./${name}`, import.meta.url)', 'new URL(name, import.meta.url)')
      )
    },
  }
}

export default defineConfig({
  // GitHub Pages serves the site under /VisualizeFPGA/ (set by the deploy workflow).
  base: process.env.BASE_PATH ?? '/',
  plugins: [react(), skipNextpnrResources()],
  worker: { format: 'es', plugins: () => [skipNextpnrResources()] },
  // YoWASP packages locate their .wasm/.tar files via import.meta.url; pre-bundling breaks that in dev
  // (the bundle ends up importing every file in .vite/deps). Add every @yowasp/* package here.
  optimizeDeps: { exclude: ['@yowasp/yosys', '@yowasp/nextpnr-ice40'] },
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.{ts,tsx}'],
    environment: 'node',
    testTimeout: 60_000, // Yosys WASM cold start is slow
  },
})
