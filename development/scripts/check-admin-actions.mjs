import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'

const worker = new URL('../../worker/', import.meta.url)
const shared = new URL('../../shared/', import.meta.url)
const cloudflareModules = {
  'cloudflare:workers': 'export const env = {}',
  'cloudflare:sockets': 'export function connect() { throw new Error("Runtime-only binding") }',
}

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (Object.hasOwn(cloudflareModules, specifier)) {
      return {
        url: 'data:text/javascript,' + encodeURIComponent(cloudflareModules[specifier]),
        shortCircuit: true,
      }
    }
    const parent = context.parentURL ?? ''
    if (specifier.startsWith('.') && specifier.endsWith('.js') && (parent.startsWith(worker.href) || parent.startsWith(shared.href))) {
      const file = new URL(specifier.replace(/\.js$/, '.ts'), context.parentURL)
      if (existsSync(file)) return next(file.href, context)
    }
    return next(specifier, context)
  },
})

try {
  const sources = readdirSync(worker, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .flatMap(entry => {
      const directory = new URL(`${entry.name}/`, worker)
      return readdirSync(directory).filter(name => /^(?:[a-z-]+-)?admin-actions\.ts$/u.test(name))
        .map(name => new URL(name, directory))
    })
    .sort((left, right) => left.href.localeCompare(right.href))
  const actions = (await Promise.all(sources.map(source => import(source.href))))
    .flatMap(module => Object.values(module))
  const { buildAdminActionRegistry } = await import(new URL('admin/actions/registry.ts', worker))
  const { adminActionRegistry } = await import(new URL('admin/actions/catalog.ts', worker))
  if (actions.some(action => typeof action?.execute !== 'function')) {
    throw new Error('Administrator action modules must export only defined actions')
  }
  const discovered = buildAdminActionRegistry(actions)
  if (discovered.size !== adminActionRegistry.size
    || [...discovered].some(([id, action]) => adminActionRegistry.get(id) !== action)) {
    throw new Error('Administrator action catalog differs from discovered module exports')
  }
  const manifest = [...discovered.values()]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map(({ id, title, description, permission, risk, retry, inputSchema, outputSchema }) => ({
      id, title, description, permission, risk, retry, inputSchema, outputSchema,
    }))
  const fixture = new URL('../tests/fixtures/admin-tools.json', import.meta.url)
  const serialized = JSON.stringify(manifest, null, 2) + '\n'
  if (process.argv.includes('--write-tools')) {
    writeFileSync(fixture, serialized)
  } else if (readFileSync(fixture, 'utf8') !== serialized) {
    throw new Error('Administrator tool metadata changed. Review the schema and authorization diff, then run node development/scripts/check-admin-actions.mjs --write-tools')
  }
  console.log(`Validated ${discovered.size} administrator actions`)
} finally {
  hooks.deregister()
}
