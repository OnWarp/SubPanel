import { describe, expect, it } from 'vitest'
import { app } from '../../../worker/app.js'
import baseline from '../fixtures/admin-routes-stage1.json'

describe('Stage 1 administrator route inventory', () => {
  it('contains every baseline administrative endpoint mounted by Hono', () => {
    const mounted = new Set(app.routes
      .filter(({ method }) => method !== 'ALL')
      .map(({ method, path }) => `${method} ${path}`))
    const expected = [
      ...baseline.endpoints, ...baseline.otherAdminEndpoints,
      'GET /api/admin/system/user-settings',
      'PUT /api/admin/system/user-settings',
      'GET /api/admin/system/agent',
      'PUT /api/admin/system/agent',
      'PATCH /api/admin/system/agent/:id',
      'GET /api/admin/system/agent/approvals/:id',
      'POST /api/admin/system/agent/approvals/:id',
    ]
    const missing = expected.filter(endpoint => !mounted.has(endpoint))
    expect(missing).toEqual([])
  })
})
