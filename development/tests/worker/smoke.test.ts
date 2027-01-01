import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { app } from '../../../worker/app.js'
import { resetData } from './helpers.js'
import staticHeaders from '../../../public/_headers?raw'

beforeEach(resetData)

it('serves the liveness endpoint with security headers', async () => {
  const response = await exports.default.fetch('https://subpanel.test/api/health')

  expect(response.status).toBe(200)
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(await response.json()).toEqual({ ok: true, version: 'dev', commit: 'dev', deployedAt: null })
})

it('reports the release bindings on the liveness endpoint', async () => {
  const response = await app.request('https://subpanel.test/api/health', {}, {
    ...env,
    APP_VERSION: '27.01.01.9',
    APP_COMMIT: 'abcdef123456',
    APP_DEPLOYED_AT: '2027-01-01T00:00:00.000Z',
  })
  expect(await response.json()).toEqual({
    ok: true, version: '27.01.01.9', commit: 'abcdef123456', deployedAt: '2027-01-01T00:00:00.000Z',
  })
})

it('keeps Cron state private when it is corrupt', async () => {
  await env.DATA.put('state:cron', '{bad')
  const response = await exports.default.fetch('https://subpanel.test/api/health')

  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ ok: true, version: 'dev', commit: 'dev', deployedAt: null })
  expect(response.headers.get('strict-transport-security')).toBe('max-age=31536000')
})

it('ships static asset security rules', async () => {
  expect(staticHeaders).toContain('X-Content-Type-Options: nosniff')
  expect(staticHeaders).toContain("Content-Security-Policy: default-src 'self'")
})
