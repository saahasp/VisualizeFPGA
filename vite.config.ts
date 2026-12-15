/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  worker: { format: 'es' },
  // YoWASP packages locate their .wasm/.tar files via import.meta.url; pre-bundling breaks that in dev
  // (the bundle ends up importing every file in .vite/deps). Add every @yowasp/* package here.
  optimizeDeps: { exclude: ['@yowasp/yosys', '@yowasp/nextpnr-ice40'] },
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.{ts,tsx}'],
    environment: 'node',
    testTimeout: 60_000, // Yosys WASM cold start is slow
  },
})
