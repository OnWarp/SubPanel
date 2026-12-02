import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig, defineProject } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      defineProject({
        plugins: [
          cloudflareTest({
            wrangler: { configPath: './wrangler.test.jsonc' },
          }),
        ],
        test: {
          name: 'worker',
          include: ['development/tests/worker/**/*.test.ts'],
          testTimeout: 20_000,
        },
      }),
      defineProject({
        test: {
          name: 'ui',
          include: ['development/tests/ui/hint-tip-position.test.ts'],
        },
      }),
    ],
  },
})
