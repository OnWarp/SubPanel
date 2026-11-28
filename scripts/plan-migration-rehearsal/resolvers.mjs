import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

export async function loadResolvers() {
  const { outputFiles: [bundle] } = await build({
    stdin: {
      contents: `
        export { resolveUserSubscription } from '../../worker/delivery/aggregate.ts'
        export { EntitlementResolver, EntitlementNotFound, instanceDisplayStatus, planUserEnabled } from '../../worker/plans/entitlements.ts'
        export { readCatalogFromD1 } from '../../worker/catalog/d1-repository.ts'
        export { bindingConfig } from '../../worker/delivery/bindings.ts'
        export { readPlanToken, readAliasTarget } from '../../worker/plans/tokens.ts'
      `,
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    },
    bundle: true,
    logLevel: 'silent',
    plugins: [{
      name: 'offline-worker-env',
      setup(plugin) {
        plugin.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: 'workers', namespace: 'offline' }))
        plugin.onLoad({ filter: /.*/, namespace: 'offline' }, () => ({ contents: 'export const env = {}' }))
      },
    }],
    platform: 'node',
    format: 'esm',
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(import.meta.url)});` },
    write: false,
  })
  return import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`)
}

export function readOnlyD1(db) {
  return {
    prepare(sql) {
      if (!/^\s*(SELECT|WITH)\b/i.test(sql)) throw new Error('Expected a resolver read')
      const query = db.prepare(sql)
      const bind = (...args) => ({
        async all() { return { results: query.all(...args) } },
        async first(column) {
          const row = query.get(...args)
          return (column ? row?.[column] : row) ?? null
        },
      })
      return { ...bind(), bind }
    },
  }
}
