/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  worker: { format: 'es' },
  // YoWASP locates its .wasm/.tar files via import.meta.url; pre-bundling breaks that in dev.
  optimizeDeps: { exclude: ['@yowasp/yosys'] },
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.{ts,tsx}'],
    environment: 'node',
    testTimeout: 60_000, // Yosys WASM cold start is slow
  },
})
