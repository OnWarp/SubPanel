import maintenanceSql from '../../../migrations/0055_site_maintenance.sql?raw'
import { AssetService } from '../../../worker/site/asset-service'
import { DEFAULT_SITE_BRAND } from '../../../shared/site-brand'
import { sanitizeBrandImage } from '../../../worker/site/image-codec'
import { PublicSiteConfigService } from '../../../worker/site/public-config-service'
import { BLUE_JPEG, BLUE_PNG, BLUE_WEBP, GREEN_PNG, INTERLACED_PNG } from '../fixtures/site-images'
import siteAssetsSql from '../../../migrations/0054_site_assets.sql?raw'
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
  await db.batch(splitSqlStatements(siteAssetsSql).map((sql) => db.prepare(sql)))
  await db.batch(splitSqlStatements(maintenanceSql).map((sql) => db.prepare(sql)))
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

function imageBytes(base64: string) {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
}

it.each([['PNG', BLUE_PNG], ['JPEG', BLUE_JPEG], ['WebP', BLUE_WEBP]])('decodes and re-encodes %s assets as metadata-free PNG', async (_, source) => {
  const clean = await sanitizeBrandImage('logo', imageBytes(source))
  expect(clean.mime).toBe('image/png')
  expect(clean.bytes.slice(0, 8)).toEqual(imageBytes('iVBORw0KGgo='))
  expect(new TextDecoder().decode(clean.bytes)).not.toContain('pHYs')
  expect((await sanitizeBrandImage('logo', clean.bytes)).bytes).toEqual(clean.bytes)
})

it('preserves pixels from interlaced PNG and PNG-backed ICO files', async () => {
  const clean = await sanitizeBrandImage('logo', imageBytes(BLUE_PNG))
  const interlaced = await sanitizeBrandImage('logo', imageBytes(INTERLACED_PNG))
  expect(interlaced.bytes).toEqual(clean.bytes)

  const png = imageBytes(BLUE_PNG)
  const ico = new Uint8Array(22 + png.length)
  ico.set([0, 0, 1, 0, 1, 0, 8, 8])
  const header = new DataView(ico.buffer)
  header.setUint32(14, png.length, true)
  header.setUint32(18, 22, true)
  ico.set(png, 22)
  expect((await sanitizeBrandImage('favicon', ico)).bytes).toEqual(clean.bytes)
})

it('rejects malformed, oversized and disguised images', async () => {
  await expect(sanitizeBrandImage('logo', new TextEncoder().encode('<svg/>'))).rejects.toMatchObject({ status: 400 })
  await expect(sanitizeBrandImage('favicon', new Uint8Array(512 * 1024 + 1))).rejects.toMatchObject({ status: 400 })
  await expect(sanitizeBrandImage('logo', imageBytes(BLUE_WEBP).subarray(0, 38))).rejects.toMatchObject({ status: 400 })
  const large = imageBytes(BLUE_WEBP)
  large[26] = 0xff
  large[27] = 0x3f
  await expect(sanitizeBrandImage('logo', large)).rejects.toThrow('图片像素过多')
})

it('publishes a display-only projection and revalidates it when image references change', async () => {
  const admin = await login()
  const upload = (body: Uint8Array<ArrayBuffer>) => fetchApi('/api/admin/site/assets?kind=logo', {
    method: 'POST', headers: { cookie: admin, origin: TEST_ORIGIN, 'content-type': 'image/png' }, body,
  })

  const before = await fetchApi('/api/public/site')
  const tag = before.headers.get('etag')!
  expect(await before.json()).toEqual(DEFAULT_SITE_BRAND)
  expect(before.headers.get('cache-control')).toContain('s-maxage=15')
  expect((await fetchApi('/api/public/site', { headers: { 'if-none-match': `W/${tag}` } })).status).toBe(304)
  expect((await fetchApi('/api/admin/site/assets?kind=logo', {
    method: 'POST', headers: { origin: TEST_ORIGIN }, body: imageBytes(BLUE_PNG),
  })).status).toBe(401)
  const uploaded = await upload(imageBytes(BLUE_PNG))
  expect(uploaded.status).toBe(201)
  expect(uploaded.headers.get('cache-control')).toBe('no-store')
  const { asset } = await uploaded.json<{ asset: { id: string; url: string } }>()
  const repeated = await (await upload(imageBytes(BLUE_PNG))).json<{ asset: typeof asset }>()
  expect(repeated.asset).toEqual(asset)
  expect((await fetchApi('/api/public/site', { headers: { 'if-none-match': tag } })).status).toBe(304)

  const save = (data: Record<string, unknown>, version: number) => fetchApi('/api/admin/site/settings', jsonRequest(data, {
    method: 'PATCH', headers: { cookie: admin, 'if-match': `"${version}"` },
  }))
  const invalidColor = await save({ accentColor: '#eee' }, 1)
  expect(await invalidColor.json()).toMatchObject({ error: { details: { field: 'accentColor' } } })
  expect((await save({ siteName: 'Brand test', logoAssetId: asset.id, accentColor: '#369' }, 1)).status).toBe(200)
  const after = await fetchApi('/api/public/site', { headers: { 'if-none-match': tag } })
  expect(after.status).toBe(200)
  expect(await after.json()).toEqual({ ...DEFAULT_SITE_BRAND, siteName: 'Brand test', logoUrl: asset.url, accentColor: '#336699' })
  const image = await fetchApi(asset.url)
  expect(image.headers.get('content-type')).toBe('image/png')
  expect(image.headers.get('cache-control')).toContain('immutable')
  expect(new Uint8Array(await image.arrayBuffer())).toEqual((await sanitizeBrandImage('logo', imageBytes(BLUE_PNG))).bytes)
  const { asset: replacement } = await (await upload(imageBytes(GREEN_PNG))).json<{ asset: typeof asset }>()
  expect(replacement.url).not.toBe(asset.url)
  expect((await save({ logoAssetId: replacement.id }, 1)).status).toBe(412)
  expect((await save({ logoAssetId: replacement.id }, 2)).status).toBe(200)
  const readFromAnotherService = new PublicSiteConfigService(db)
  expect((await readFromAnotherService.get()).logoUrl).toBe(replacement.url)
  expect(await readFromAnotherService.mailBrand()).toEqual({
    siteName: 'Brand test', logoUrl: `https://sub.warp.dpdns.org${replacement.url}`,
  })
  expect((await fetchApi(asset.url)).status).toBe(200)
  await db.prepare("UPDATE site_assets SET retain_until = '2000-01-01T00:00:00.000Z'").run()
  await new AssetService(db, env.DATA).cleanup()
  expect((await fetchApi(asset.url)).status).toBe(404)
  expect((await fetchApi(replacement.url)).status).toBe(200)
})

it('requires confirmation, publishes maintenance atomically and exempts recovery paths', async () => {
  const admin = await login()
  await createFixtureAccount('member', 'correct horse battery staple')
  const member = await login('member', 'correct horse battery staple')
  const publicBefore = await fetchApi('/api/public/site')
  const oldTag = publicBefore.headers.get('etag')!
  const version = (await new SiteSettingsService(db).get()).version
  const change = {
    version, maintenanceEnabled: true, maintenanceMessage: '升级中，稍后再试',
  }
  const patch = (body: object, cookie = admin) =>
    fetchApi('/api/admin/site/settings', jsonRequest(body, { method: 'PATCH', headers: { cookie } }))
  expect((await patch(change)).status).toBe(400)
  expect((await patch({ ...change, confirmMaintenance: true }, member)).status).toBe(403)
  expect((await patch({ ...change, confirmMaintenance: true, maintenanceMessage: '维'.repeat(501) })).status).toBe(400)
  expect((await patch({ ...change, confirmMaintenance: true })).status).toBe(200)
  expect((await patch({ ...change, confirmMaintenance: true })).status).toBe(409)
  const publicAfter = await fetchApi('/api/public/site', { headers: { 'if-none-match': oldTag } })
  expect(publicAfter.status).toBe(200)
  expect(publicAfter.headers.get('cdn-cache-control')).toBe('no-cache')
  expect(await publicAfter.json()).toMatchObject({ maintenanceEnabled: true, maintenanceMessage: change.maintenanceMessage })
  const blocked = await fetchApi('/api/account/subscription-platforms', withCookie(member))
  expect(blocked.status).toBe(503)
  expect(blocked.headers.get('retry-after')).toBe('60')
  expect(await blocked.json()).toMatchObject({ error: { code: 'MAINTENANCE_MODE', message: change.maintenanceMessage } })
  const document = await fetchApi('/home', { headers: { accept: 'text/html' } })
  expect(document.status).toBe(503)
  expect(await document.text()).toContain(change.maintenanceMessage)
  expect((await fetchApi('/api/health')).status).toBe(200)
  expect((await fetchApi('/api/admin/site/settings', withCookie(admin))).status).toBe(200)
  expect(await login()).toBeTruthy()
  expect((await fetchApi('/sub/nonexistent')).status).not.toBe(503)
  expect((await patch({ version: version + 1, maintenanceEnabled: false })).status).toBe(200)
  expect((await fetchApi('/api/account/subscription-platforms', withCookie(member))).status).toBe(200)
})

it('renders mail using the site name, configured absolute logo URL and escaped content', async () => {
  const { templateContent } = await import('../../../worker/admin/templates')
  const asset = await new AssetService(db, env.DATA).upload('logo', new Blob([
    Uint8Array.from(atob(BLUE_PNG), (character) => character.charCodeAt(0)),
  ]).stream())
  const admin = await login()
  const response = await fetchApi('/api/admin/site/settings', jsonRequest({
    siteName: 'North & South', version: 1, logoAssetId: asset.id,
  }, { method: 'PATCH', headers: { cookie: admin } }))
  expect(response.status).toBe(200)
  const content = await templateContent(db, 'verification', { username: '<user>', code: '123456', purpose: '注册' })
  expect(content.subject).toContain('North & South')
  expect(content.html).toContain('North &amp; South')
  expect(content.html).toContain('src="https://sub.warp.dpdns.org' + asset.url + '"')
  expect(content.html).toContain('&lt;user&gt;')
})
