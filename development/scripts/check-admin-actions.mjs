import { existsSync, readdirSync } from 'node:fs'
import { registerHooks } from 'node:module'

const worker = new URL('../../worker/', import.meta.url)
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
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.startsWith(worker.href)) {
      const file = new URL(specifier.replace(/\.js$/, '.ts'), context.parentURL)
      if (existsSync(file)) return next(file.href, context)
    }
    return next(specifier, context)
  },
})

try {
  const sources = readdirSync(worker, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => new URL(`${entry.name}/admin-actions.ts`, worker))
    .filter(source => existsSync(source))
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
  console.log(`Validated ${discovered.size} administrator actions`)
} finally {
  hooks.deregister()
}
