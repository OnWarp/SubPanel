// Socket-free subset; canonical Worker integration coverage remains npm test.
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    pool: 'threads',
    include: [
      'development/tests/ui/invite-routes.test.ts',
      'development/tests/ui/navigation-structure.test.ts',
      'development/tests/ui/user-destinations.test.ts',
      'development/tests/ui/users-page.test.tsx',
      'development/tests/ui/review-pr1.test.tsx',
      'development/tests/ui/review-pr4.test.tsx',
      'development/tests/ui/data-cache.test.ts',
      'development/tests/ui/user-pages-style.test.tsx',
      'development/tests/ui/my-plans.test.tsx',
      'development/tests/ui/entitlement-names.test.ts',
      'development/tests/ui/hint-tip-position.test.ts',
      'development/tests/ui/platform-settings.test.ts',
      'development/tests/worker/catalog-counts.test.ts',
      'development/tests/worker/catalog-remote.test.ts',
      'development/tests/worker/delivery-renderers-compat.test.ts',
      'development/tests/worker/delivery-renderers.test.ts',
      'development/tests/worker/frontend-api.test.ts',
      'development/tests/worker/frontend-diagnostics.test.ts',
      'development/tests/worker/http.test.ts',
      'development/tests/worker/import-uri.test.ts',
      'development/tests/worker/kb-markdown.test.ts',
      'development/tests/worker/loon-compat.test.ts',
    ],
  },
})
