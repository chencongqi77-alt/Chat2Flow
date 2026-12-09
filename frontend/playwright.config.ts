import { defineConfig } from '@playwright/test'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  testDir: './tests',
  timeout: 90_000,
  expect: { timeout: 25_000 },
  outputDir: process.env.JAVACAM_RUNTIME_DIR ? join(process.env.JAVACAM_RUNTIME_DIR, 'dev', 'playwright') : fileURLToPath(new URL('../data/dev/playwright', import.meta.url)),
  use: {
    baseURL: `http://127.0.0.1:${process.env.FRONTEND_PORT || 5173}`,
    browserName: 'chromium',
    viewport: { width: 1360, height: 900 },
    locale: 'zh-CN',
  },
})
