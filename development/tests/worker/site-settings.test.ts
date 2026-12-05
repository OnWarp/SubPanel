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
import mcpMigration from '../../../migrations/0050_mcp_admin.sql?raw'
import approvalMigration from '../../../migrations/0052_plan_mcp_tasks.sql?raw'
import { ACCOUNTS_D1_READY_KEY, markModuleReady } from '../../../worker/db/module-switch'
import { DOMAIN_VERIFY_PATH } from '../../../worker/domains/verification-contract'
import { tokenDigest } from '../../../worker/mcp/oauth'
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
it('uses the public probe for delegated verification and freezes both primary update paths', async () => {
  await markModuleReady(db, ACCOUNTS_D1_READY_KEY)
  await setupAdmin()
  const cookie = await login()
  for (const migration of [mcpMigration, approvalMigration]) {
    await db.batch(splitSqlStatements(migration).map(sql => db.prepare(sql)))
  }
  const access = 'b'.repeat(64)
  const resource = 'http://127.0.0.1:49158/mcp'
  const now = Date.now()
  await db.prepare("INSERT INTO system_settings(key,value,updated_at) VALUES ('mcp_enabled','true',?)")
    .bind(new Date(now).toISOString()).run()
  await db.prepare(`INSERT INTO mcp_grants(id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
    SELECT 'domain-test', id, session_version, 'subpanel-sdk-local', ?, ?, '{"users":"all"}', ?, ? FROM users WHERE role='admin'`)
    .bind(resource, JSON.stringify(['domains.create', 'domains.update', 'domains.verify', 'domains.primary',
      'domains.delete', 'site_settings.write']), now + 300_000, now).run()
  await db.prepare("INSERT INTO mcp_tokens(digest,grant_id,kind,expires_at) VALUES (?,'domain-test','access',?)")
    .bind(await tokenDigest(access), now + 300_000).run()
  async function call<T>(name: string, args: Record<string, unknown>) {
    const response = await exports.default.fetch(resource, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + access, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
    expect(response.status).toBe(200)
    return (await response.json<{ result: { structuredContent?: T; content: { text: string }[] } }>()).result
  }
  const confirm = (id: string) => fetchApi('/api/admin/system/agent/approvals/' + id,
    withCookie(cookie, jsonRequest({})))
  const readApproval = (id: string) => fetchApi('/api/admin/system/agent/approvals/' + id, withCookie(cookie))
  const create = { purpose: 'panel', hostname: 'mcp-domain.example', key: 'create-1' }
  type Binding = { domain: { id: string; enabled: boolean; isPrimary: boolean; verificationStatus: string; note: string } }
  const created = await call<Binding>('system_domains_create', create)
  expect(created.structuredContent?.domain).toMatchObject({ enabled: false, verificationStatus: 'pending' })
  expect(await call('system_domains_create', create)).toEqual(created)
  expect(JSON.stringify(await call('system_domains_create', { ...create, hostname: 'different.example' })))
    .toContain('IDEMPOTENCY_CONFLICT')

  const id = created.structuredContent!.domain.id
  const domainTarget = { purpose: 'panel', id }
  const issue = { ...domainTarget, key: 'challenge-1' }
  const challengeResult = await call<{ challenge: { nonce: string; challengeId: string } }>('system_domains_challenge_create', issue)
  expect(await call('system_domains_challenge_create', issue)).toEqual(challengeResult)
  const challenge = challengeResult.structuredContent!.challenge
  const proofResponse = await exports.default.fetch('https://' + create.hostname + DOMAIN_VERIFY_PATH + '?challenge=' + challenge.nonce)
  expect(proofResponse.status).toBe(200)
  const proof = await proofResponse.json()
  expect((await call<Binding>('system_domains_verify_create', { ...domainTarget, proof })).structuredContent?.domain)
    .toMatchObject({ verificationStatus: 'verified', enabled: false })
  expect((await call<Binding>('system_domains_update', { ...domainTarget, enabled: true, note: 'candidate' })).structuredContent?.domain)
    .toMatchObject({ enabled: true, isPrimary: false, note: 'candidate' })

  const settings = new SiteSettingsService(db)
  const initial = await settings.get()
  const patch = { version: initial.version, primaryDomainId: id }
  type Preview = { approvalId: string; targets: { purpose: string; id: string }[] }
  const previewResult = await call<Preview>('site_settings_update', patch)
  expect(previewResult.structuredContent).toMatchObject({ state: 'approval_required', targets: [domainTarget] })
  const preview = previewResult.structuredContent!
  expect((await settings.get()).primaryDomainId).toBe(initial.primaryDomainId)
  const view = await readApproval(preview.approvalId)
  expect(view.status).toBe(200)
  expect(await view.json()).toMatchObject({ targets: [domainTarget], actionId: 'site_settings_update' })
  expect(JSON.stringify(await call('site_settings_update', { ...patch, approvalId: preview.approvalId }))).toContain('APPROVAL_EXPIRED')
  expect((await confirm(preview.approvalId)).status).toBe(200)
  expect(JSON.stringify(await call('site_settings_update', { ...patch, siteName: 'modified', approvalId: preview.approvalId })))
    .toContain('APPROVAL_EXPIRED')
  await call('system_domains_update', { ...domainTarget, note: 'candidate replaced' })
  expect(JSON.stringify(await call('site_settings_update', { ...patch, approvalId: preview.approvalId }))).toContain('APPROVAL_EXPIRED')

  const fresh = (await call<Preview>('site_settings_update', patch)).structuredContent!
  expect((await confirm(fresh.approvalId)).status).toBe(200)
  const applied = await call('site_settings_update', { ...patch, approvalId: fresh.approvalId })
  expect(applied.structuredContent).toMatchObject({ settings: { primaryDomainId: id, version: initial.version + 1 } })
  expect(JSON.stringify(await call('site_settings_update', { ...patch, approvalId: fresh.approvalId }))).toContain('APPROVAL_EXPIRED')

  const oldPrimary = { purpose: 'panel', id: initial.primaryDomainId }
  const primary = (await call<Preview>('system_domains_primary_create', oldPrimary)).structuredContent!
  expect((await confirm(primary.approvalId)).status).toBe(200)
  expect((await call('system_domains_primary_create', { ...oldPrimary, approvalId: primary.approvalId })).structuredContent)
    .toMatchObject({ domain: { id: oldPrimary.id, isPrimary: true }, refreshList: true })

  expect((await call<Binding>('system_domains_update', { ...domainTarget, enabled: false })).structuredContent?.domain)
    .toMatchObject({ enabled: false, isPrimary: false })
  const removal = (await call<Preview>('system_domains_delete', domainTarget)).structuredContent!
  expect((await confirm(removal.approvalId)).status).toBe(200)
  expect((await call('system_domains_delete', { ...domainTarget, approvalId: removal.approvalId })).structuredContent)
    .toEqual({ ok: true })

  const audits = await db.prepare(`SELECT action,detail FROM audit_logs WHERE
    target_id=? OR action IN ('domain.primary','site.settings.update')`).bind(id).all<{ action: string; detail: string }>()
  expect(audits.results.map(row => row.action).sort()).toEqual([
    'domain.challenge', 'domain.create', 'domain.delete', 'domain.primary', 'domain.update',
    'domain.update', 'domain.update', 'domain.verify', 'site.settings.update',
  ])
  expect(audits.results.every(row => JSON.parse(row.detail).source === 'mcp')).toBe(true)
  expect(JSON.stringify(audits.results)).not.toContain(challenge.nonce)

  const lastAudit = await db.prepare('SELECT max(rowid) AS last FROM audit_logs').first<number>('last')
  const collection = '/api/admin/system/domains/panel'
  const webWrite = (path: string, method: string, body: unknown) =>
    fetchApi(path, withCookie(cookie, jsonRequest(body, { method })))
  const webHost = 'web-domain.example'
  const webCreated = await webWrite(collection, 'POST', { hostname: webHost })
  expect(webCreated.status).toBe(201)
  const webBinding = (await webCreated.json<Binding>()).domain
  expect(webBinding).toMatchObject({ enabled: false, verificationStatus: 'pending' })
  const webPath = `${collection}/${webBinding.id}`
  const webIssued = await webWrite(webPath + '/challenge', 'POST', {})
  expect(webIssued.status).toBe(200)
  expect(webIssued.headers.get('cache-control')).toBe('no-store')
  const webChallenge = (await webIssued.json<{ challenge: { nonce: string; challengeId: string } }>()).challenge
  expect(webChallenge).toMatchObject({ nonce: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), challengeId: expect.any(String) })
  const webProof = await exports.default.fetch('https://' + webHost + DOMAIN_VERIFY_PATH + '?challenge=' + webChallenge.nonce)
  expect(webProof.status).toBe(200)
  const webVerified = await webWrite(webPath + '/verify', 'POST', { proof: await webProof.json() })
  expect(webVerified.status).toBe(200)
  expect(await webVerified.json()).toMatchObject({ domain: { verificationStatus: 'verified', enabled: false } })
  const webUpdated = await webWrite(webPath, 'PATCH', { enabled: true, note: 'candidate' })
  expect(webUpdated.status).toBe(200)
  expect(await webUpdated.json()).toMatchObject({ domain: { enabled: true, isPrimary: false, note: 'candidate' } })
  const current = await settings.get()
  const webSettings = await webWrite('/api/admin/site/settings', 'PATCH', { version: current.version, primaryDomainId: webBinding.id })
  expect(webSettings.status).toBe(200)
  expect(webSettings.headers.get('etag')).toBe(`"${current.version + 1}"`)
  expect(await webSettings.json()).toMatchObject({ settings: { primaryDomainId: webBinding.id, version: current.version + 1 } })
  const webPrimary = await webWrite(`${collection}/${oldPrimary.id}/primary`, 'POST', {})
  expect(webPrimary.status).toBe(200)
  expect(await webPrimary.json()).toMatchObject({ domain: { id: oldPrimary.id, isPrimary: true }, refreshList: true })
  const webRemoved = await fetchApi(webPath, withCookie(cookie, { method: 'DELETE', headers: { origin: TEST_ORIGIN } }))
  expect(webRemoved.status).toBe(204)
  expect(await webRemoved.text()).toBe('')
  const webAudits = await db.prepare(`SELECT action,detail FROM audit_logs WHERE rowid > ? AND
    (target_id=? OR action IN ('domain.primary','site.settings.update')) ORDER BY action`)
    .bind(lastAudit, webBinding.id).all<{ action: string; detail: string }>()
  expect(webAudits.results.map(row => ({ action: row.action, source: JSON.parse(row.detail).source }))).toEqual(
    ['domain.challenge', 'domain.create', 'domain.delete', 'domain.primary', 'domain.update', 'domain.verify', 'site.settings.update']
      .map(action => ({ action, source: 'web' })),
  )
  expect(JSON.stringify(webAudits.results)).not.toContain(webChallenge.nonce)
})
