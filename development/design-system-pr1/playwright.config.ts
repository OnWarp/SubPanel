import { defineConfig } from '@playwright/test'

const port = process.env.SUBPANEL_BASELINE_PORT ?? '4173'
if (!['4173', '4174', '4175'].includes(port) || process.env.SUBPANEL_EXTERNAL_SERVER !== '1') {
  throw new Error('Start the external local Vite server using the README instructions.')
}

export default defineConfig({
  testDir: '.',
  testMatch: 'baseline.spec.ts',
  outputDir: '../../test-results/design-system-pr1',
  snapshotPathTemplate: '{testDir}/baselines/{arg}{ext}',
  updateSnapshots: 'none',
  workers: 1,
  retries: 0,
  reporter: 'list',
  expect: { toHaveScreenshot: { threshold: 0, maxDiffPixels: 0 } },
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    browserName: 'chromium',
    channel: 'chromium',
    headless: true,
    deviceScaleFactor: 1,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  },
})
