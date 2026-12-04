import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import migrationSql from '../../../migrations/0051_site_settings.sql?raw'
import { DomainService, invalidateGateCache, putDomainRestrictionEnabled } from '../../../worker/domains/domain-service'
import { requestHostname } from '../../../worker/domains/host-gate'
import { safeRedirectTarget } from '../../../worker/site/redirect'
import { SiteSettingsService } from '../../../worker/site/settings-service'
import { SiteUrlService } from '../../../worker/site/urls'
import { applyMigrations, emptyDatabase, splitSqlStatements } from './d1'
import {
  createFixtureAccount,
  jsonRequest,
  login,
  setupAdmin,
  TEST_ORIGIN,
  withCookie,
} from './helpers'

const db = env.DB
const fetchApi = (path: string, init: RequestInit = {}) => exports.default.fetch(`${TEST_ORIGIN}${path}`, init)

async function applySiteMigration() {
  await db.batch(splitSqlStatements(migrationSql).map((sql) => db.prepare(sql)))
}

beforeEach(async () => {
  await emptyDatabase(db)
  await applyMigrations(db)
  await applySiteMigration()
  await setupAdmin()
})

it('rejects unsafe redirects and ignores untrusted forwarded hosts', () => {
  expect(safeRedirectTarget('/register?inviteCode=abc')).toBe('/register?inviteCode=abc')
  expect(safeRedirectTarget('//evil.example')).toBeNull()
  expect(safeRedirectTarget('https://evil.example/phish')).toBeNull()
  expect(safeRedirectTarget('https://evil.example/phish', ['panel.example'])).toBeNull()
  expect(safeRedirectTarget('https://panel.example/login', ['panel.example'])).toBe('https://panel.example/login')
  expect(safeRedirectTarget('/\\evil.example')).toBeNull()
  expect(safeRedirectTarget('javascript:alert(1)')).toBeNull()

  const headers = new Headers({ 'x-forwarded-host': 'sub.warp.dpdns.org', 'cf-connecting-ip': '192.0.2.10' })
  const url = new URL('https://evil.example/login')
  expect(requestHostname(url, headers, [])).toBe('evil.example')
  expect(requestHostname(url, headers, ['192.0.2.11'])).toBe('evil.example')
  expect(requestHostname(url, headers, ['192.0.2.10'])).toBe('sub.warp.dpdns.org')
})

it('keeps invite redirects on a relative path', async () => {
  const response = await fetchApi('/api/invites/abc', { redirect: 'manual' })
  expect(response.status).toBe(302)
  expect(response.headers.get('location')).toBe('/register?inviteCode=abc')
})

it('validates settings, conflicts on a stale version, and prefers the new origin', async () => {
  const admin = await login()
  const auth = withCookie(admin)
  const first = await fetchApi('/api/admin/site/settings', auth)
  expect(first.status).toBe(200)
  expect(first.headers.get('etag')).toBe('"1"')
  const initial = await first.json<{ settings: { siteName: string; version: number; source: string; primaryDomainId: string; subscriptionDomainId: string } }>()
  expect(initial.settings).toMatchObject({
    siteName: 'SubPanel',
    version: 1,
    source: 'site_settings',
    primaryDomainId: 'dom_panel_primary',
    subscriptionDomainId: 'dom_sub_primary',
  })

  const missing = await fetchApi('/api/admin/site/settings')
  expect(missing.status).toBe(401)
  await createFixtureAccount('member', 'correct horse battery staple')
  const member = await login('member', 'correct horse battery staple')
  expect((await fetchApi('/api/admin/site/settings', withCookie(member))).status).toBe(403)

  const emptyName = await fetchApi('/api/admin/site/settings', jsonRequest({ siteName: ' ', version: 1 }, { method: 'PATCH', headers: { cookie: admin } }))
  expect(emptyName.status).toBe(400)
  const markup = await fetchApi('/api/admin/site/settings', jsonRequest({ siteDescription: '<script>', version: 1 }, { method: 'PATCH', headers: { cookie: admin } }))
  expect(markup.status).toBe(400)
  const tooLong = await fetchApi('/api/admin/site/settings', jsonRequest({ siteName: '名'.repeat(65), version: 1 }, { method: 'PATCH', headers: { cookie: admin } }))
  expect(tooLong.status).toBe(400)
  const noVersion = await fetchApi('/api/admin/site/settings', jsonRequest({ siteName: 'Panel' }, { method: 'PATCH', headers: { cookie: admin } }))
  expect(noVersion.status).toBe(400)

  const saved = await fetchApi('/api/admin/site/settings', jsonRequest({
    siteName: 'Panel P0',
    siteShortName: 'P0',
    siteDescription: '兼容说明',
    basePath: '/prefix',
    version: 1,
  }, { method: 'PATCH', headers: { cookie: admin, 'if-match': '"1"' } }))
  expect(saved.status).toBe(200)
  const savedBody = await saved.json<{ settings: { siteName: string; basePath: string; version: number } }>()
  expect(savedBody.settings).toMatchObject({ siteName: 'Panel P0', siteShortName: 'P0', basePath: '/prefix', version: 2 })
  expect(saved.headers.get('etag')).toBe('"2"')

  const stale = await fetchApi('/api/admin/site/settings', jsonRequest({ siteName: 'Other', version: 1 }, { method: 'PATCH', headers: { cookie: admin } }))
  expect(stale.status).toBe(409)
  const precondition = await fetchApi('/api/admin/site/settings', jsonRequest({ siteName: 'Other', version: 1 }, { method: 'PATCH', headers: { cookie: admin, 'if-match': '"1"' } }))
  expect(precondition.status).toBe(412)
  expect(await (await fetchApi('/api/admin/site/settings', auth)).json()).toMatchObject({ settings: { siteName: 'Panel P0', version: 2 } })

  const urls = new SiteUrlService(db)
  expect(await urls.panelUrl('/login')).toBe('https://sub.warp.dpdns.org/prefix/login')
  expect(await urls.subscriptionUrl('/s/token-1')).toBe('https://sub.warp.dpdns.org/prefix/s/token-1')
  expect(await urls.publicAssetUrl('/logo.png')).toBe('https://sub.warp.dpdns.org/prefix/logo.png')
  expect(await urls.panelUrl('https://evil.example')).toBeNull()

  const legacyKey = await db.prepare("SELECT value FROM system_settings WHERE key = 'primary_subscription_domain_id'").first<{ value: string }>()
  const service = new DomainService(db)
  const backup = await service.create('subscription', { hostname: 'backup.example.com' })
  await db.prepare("UPDATE domains SET verification_status = 'verified', verified_at = ? WHERE hostname = ?")
    .bind('2026-01-01T00:00:00.000Z', 'backup.example.com').run()
  await service.update('subscription', backup.id, { enabled: true })
  await db.prepare("UPDATE site_settings SET subscription_domain_id = ? WHERE id = 'default'").bind(backup.id).run()
  expect(await service.getOrigin('subscription')).toBe('https://backup.example.com/prefix')
  await db.prepare("DELETE FROM site_settings").run()
  expect(await service.getOrigin('subscription')).toBe('https://sub.warp.dpdns.org')
  expect(await new SiteSettingsService(db).get()).toMatchObject({ source: 'legacy', subscriptionDomainId: 'dom_sub_primary', siteName: 'SubPanel' })

  await db.batch(splitSqlStatements(migrationSql).map((sql) => db.prepare(sql)))
  await service.setPrimary('subscription', backup.id)
  expect(await db.prepare('SELECT subscription_domain_id FROM site_settings').first()).toEqual({ subscription_domain_id: backup.id })
  expect(await db.prepare("SELECT value FROM system_settings WHERE key = 'primary_subscription_domain_id'").first()).toEqual(legacyKey)

  const audit = await db.prepare("SELECT count(*) AS total FROM audit_logs WHERE action = 'site.settings.update'").first<{ total: number }>()
  expect(audit).toEqual({ total: 1 })
})

it('rejects an unknown host and accepts a forwarded host only from a configured proxy', async () => {
  const admin = await login()
  await putDomainRestrictionEnabled(db, true)
  invalidateGateCache(db)
  const spoofed = await exports.default.fetch(`${TEST_ORIGIN}/api/account/subscription-platforms`, {
    headers: { cookie: admin, 'x-forwarded-host': 'sub.warp.dpdns.org' },
  })
  expect(spoofed.status).toBe(404)
  expect(await spoofed.json()).toMatchObject({ error: { code: 'DOMAIN_NOT_ALLOWED' } })

  const peer = '192.0.2.10'
  await db.prepare("UPDATE site_settings SET trusted_proxies = ? WHERE id = 'default'").bind(peer).run()
  const trusted = await exports.default.fetch(`${TEST_ORIGIN}/api/account/subscription-platforms`, {
    headers: { cookie: admin, 'x-forwarded-host': 'sub.warp.dpdns.org', 'cf-connecting-ip': peer },
  })
  expect(trusted.status).toBe(200)
  const wrongPeer = await exports.default.fetch(`${TEST_ORIGIN}/api/account/subscription-platforms`, {
    headers: { cookie: admin, 'x-forwarded-host': 'sub.warp.dpdns.org', 'cf-connecting-ip': '192.0.2.11' },
  })
  expect(wrongPeer.status).toBe(404)
})
