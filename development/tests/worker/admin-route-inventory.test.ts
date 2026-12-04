import { describe, expect, it } from 'vitest'
import { app } from '../../../worker/app.js'
import baseline from '../fixtures/admin-routes-stage1.json'

describe('Stage 1 administrator route inventory', () => {
  it('contains every baseline administrative endpoint mounted by Hono', () => {
    const mounted = new Set(app.routes
      .filter(({ method }) => method !== 'ALL')
      .map(({ method, path }) => `${method} ${path}`))
    const missing = [...baseline.endpoints, ...baseline.otherAdminEndpoints].filter((endpoint) => !mounted.has(endpoint))
    expect(missing).toEqual([])
  })
})
