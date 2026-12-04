import { describe, expect, it } from 'vitest'
import { adminActionRegistry } from '../../../worker/admin/actions/catalog.js'
import { app } from '../../../worker/app.js'
import mapping from '../fixtures/admin-action-mapping.json'

const mappings = [...mapping.endpoints, ...mapping.otherAdminEndpoints]

function missingMapping(mounted: Iterable<string>, known: ReadonlySet<string>) {
  return [...mounted].filter(endpoint => !known.has(endpoint)).map(endpoint => {
    const [, path] = endpoint.split(' ')
    const module = path.split('/')[3] ?? path
    return `${endpoint} (module: ${module})`
  })
}

describe('Stage 3 administrator route inventory', () => {
  it('matches mounted administrator routes in both directions', () => {
    const otherPrefixes = new Set(mapping.otherAdminEndpoints.map(({ endpoint }: { endpoint: string }) => endpoint))
    const mounted = new Set(app.routes
      .filter(({ method }) => method !== 'ALL')
      .map(({ method, path }) => `${method} ${path}`)
      .filter(endpoint => endpoint.includes(' /api/admin/') || otherPrefixes.has(endpoint)))
    const known = new Set(mappings.map(({ endpoint }) => endpoint))
    expect(known.size).toBe(mappings.length)
    expect(missingMapping(mounted, known), 'Mounted administrator routes missing action mappings').toEqual([])
    expect([...known].filter(endpoint => !mounted.has(endpoint)), 'Action mappings without a mounted route').toEqual([])
  })

  it('reports the method, path and module of a route without a mapping', () => {
    expect(missingMapping(['POST /api/admin/plans/:id/example'], new Set())).toEqual([
      'POST /api/admin/plans/:id/example (module: plans)',
    ])
  })

  it('covers registered operations and introduces no new unregistered actions', () => {
    const actions = new Set(mappings.flatMap(({ action }) => action === null ? [] : [action]))
    for (const id of adminActionRegistry.keys()) expect(actions.has(id), id).toBe(true)
    const missing = [...actions].filter(id => !adminActionRegistry.has(id)).sort()
    expect(missing).toEqual(mapping.existingUnregisteredActions)
    for (const row of mappings) {
      if (row.action !== null) continue
      expect(row.reason, row.endpoint).toMatch(/^(local-ui|status|download|duplicate)$/)
      expect(row.detail, row.endpoint).toBeTruthy()
      if (row.reason === 'duplicate') expect(actions.has(row.detail), row.endpoint).toBe(true)
    }
  })
})
