import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

const ORIGIN = 'https://subpanel.test'
const browserHeaders = {
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
}

type ErrorBody = { error: { code: string; message: string } }

describe('SPA fallback', () => {
  // Allow for Worker cold starts on the first request through D1 and Assets.
  it('serves the app shell for a browser navigation to a deep link', { timeout: 90_000 }, async () => {
    for (const path of ['/login', '/users', '/invites', '/invite/' + 'A'.repeat(43), '/register?inviteCode=' + 'A'.repeat(43)]) {
      const response = await exports.default.fetch(`${ORIGIN}${path}`, { headers: browserHeaders })
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/html')
      expect(response.headers.get('content-security-policy')).toContain("connect-src 'self' https://*/api/system/instance")
      expect(await response.text()).toContain('spa-shell-test-fixture')
    }
  })

  it.each([
    '/', '/home', '/home/', '/dashboard',
    '/catalog/nodes', '/catalog/sources',
    '/delivery/subscriptions', '/plans',
    '/users', '/invites', '/users/recycle-bin',
    '/delivery/tickets', '/delivery/tickets/tkt_1', '/operations/notices', '/kb/manage', '/catalog/apps',
    '/system', '/system/registration', '/system/mail', '/system/distribution', '/operations/distribution', '/system/status', '/audit-logs',
    '/system/notices', '/system/app-downloads', '/account',
    '/admin', '/admin/upstream', '/admin/nodes', '/admin/plans/plan_1', '/admin/redeem-codes',
    '/admin/users/invites', '/admin/tickets/tkt_1', '/admin/settings/mcp',
    '/admin/notifications/channels', '/admin/activity/event_1', '/admin/audit',
    '/downloads', '/knowledge/article_1',
  ])('serves HTTP 200 for a browser document request to %s', async (path) => {
    const response = await exports.default.fetch(`${ORIGIN}${path}`, { headers: browserHeaders })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    expect(await response.text()).toContain('spa-shell-test-fixture')
  })

  it.each(['/', '/home'])('serves the app shell for a generic request to %s', async path => {
    const response = await exports.default.fetch(`${ORIGIN}${path}`, { headers: { accept: '*/*' } })
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('spa-shell-test-fixture')
  })

  it('serves the app shell for a HEAD request to a deep link', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/kb`, {
      method: 'HEAD',
      headers: browserHeaders,
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
  })

  it('keeps the JSON 404 for unknown API routes even for browsers', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/api/no-such-route`, {
      headers: browserHeaders,
    })
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({
      error: { code: 'NOT_FOUND', message: '请求的资源不存在' },
    })
  })

  it('keeps the JSON 404 for non-HTML clients on page paths', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/login`, {
      headers: { accept: 'application/json' },
    })
    expect(response.status).toBe(404)
    expect(((await response.json()) as ErrorBody).error.code).toBe('NOT_FOUND')
  })

  it('keeps the JSON 404 for non-GET requests on page paths', async () => {
    const response = await exports.default.fetch(`${ORIGIN}/login`, {
      method: 'POST',
      headers: { ...browserHeaders, origin: ORIGIN },
    })
    expect(response.status).toBe(404)
    expect(((await response.json()) as ErrorBody).error.code).toBe('NOT_FOUND')
  })
})
