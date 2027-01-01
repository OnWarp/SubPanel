import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig, defineProject } from 'vitest/config'

export default defineConfig({
  cacheDir: '.vite-b/test',
  test: {
    projects: [
      defineProject({
        test: {
          name: 'scripts',
          include: ['development/tests/scripts/**/*.test.mjs'],
        },
      }),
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
        server: { ws: false, watch: null },
        test: {
          name: 'ui',
          include: [
            'development/tests/controls/controls.test.tsx',
            'development/tests/controls/design-v2-p2.test.tsx',
            'development/tests/ui/backup-drill-dry-run.test.ts',
            'development/tests/ui/hint-tip-position.test.ts',
            'development/tests/ui/page-patterns.test.tsx',
            'development/tests/ui/distribution.test.ts',
            'development/tests/ui/navigation-structure.test.ts',
            'development/tests/ui/pagination.test.ts',
            'development/tests/ui/refresh-queue.test.ts',
            'development/tests/ui/password-recovery.test.tsx',
            'development/tests/ui/review-pr1.test.tsx',
            'development/tests/ui/review-pr4.test.tsx',
            'development/tests/ui/users-page.test.tsx',
            'development/tests/ui/plan-nodes-ui.test.tsx',
            'development/tests/ui/design-tokens.test.ts',
            'development/tests/ui/data-cache-sensitive.test.ts',
            'development/tests/ui/domain-primary-gate.test.ts',
            'development/tests/ui/layout-feedback-c1.test.ts',
            'development/tests/ui/mitce-page.test.tsx',
            'development/tests/ui/redeem-generate-body.test.ts',
            'development/tests/ui/client-install-button.test.tsx',
            'development/tests/ui/distribution-user-flow.test.tsx',
            'development/tests/ui/my-plans.test.tsx',
            'development/tests/ui/navigation-structure.test.ts',
            'development/tests/ui/user-destinations.test.ts',
            'development/tests/ui/user-pages-style.test.tsx',
            'development/tests/ui/toast.test.tsx',
          ],
        },
      }),
    ],
  },
})
