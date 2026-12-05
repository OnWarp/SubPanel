import maintenanceSql from '../../../migrations/0055_site_maintenance.sql?raw'
import siteAssetsSql from '../../../migrations/0054_site_assets.sql?raw'
import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import migrationSql from '../../../migrations/0051_site_settings.sql?raw'
import { createDomainProof, issueDomainChallenge, verifyDomain } from '../../../worker/domains/verification'
import { DomainService, invalidateGateCache, putDomainRestrictionEnabled } from '../../../worker/domains/domain-service'
import { resolveTxt, txtRecordName } from '../../../worker/domains/dns-txt'
import { assessResolution, isBlockedAddress, runActiveProbe } from '../../../worker/domains/probe-guard'
import { platformDomainAdapter } from '../../../worker/domains/platform-adapter'
import { getOrCreateCryptoMaterial } from '../../../worker/platform/crypto'
import { safeRedirectTarget } from '../../../worker/site/redirect'
import { SiteUrlService } from '../../../worker/site/urls'
import { applyMigrations, emptyDatabase, splitSqlStatements } from './d1'
import { jsonRequest, login, setupAdmin, TEST_ORIGIN, withCookie } from './helpers'

const db = env.DB
const fetchApi = (path: string, init: RequestInit = {}) => exports.default.fetch(`${TEST_ORIGIN}${path}`, init)
const fetchHost = (host: string, path: string, init: RequestInit = {}) => exports.default.fetch(`https://${host}${path}`, init)

let admin = ''

async function applySiteMigration() {
  await db.batch(splitSqlStatements(migrationSql).map((sql) => db.prepare(sql)))
  await db.batch(splitSqlStatements(siteAssetsSql).map((sql) => db.prepare(sql)))
  await db.batch(splitSqlStatements(maintenanceSql).map((sql) => db.prepare(sql)))
}

async function snapshot() {
  const [bindings, settings, domains, tokens] = await Promise.all([
    db.prepare('SELECT id, purpose, enabled, is_primary FROM domain_bindings ORDER BY id').all(),
    db.prepare("SELECT version, primary_domain_id, subscription_domain_id, site_name, trusted_proxies FROM site_settings WHERE id = 'default'").all(),
    db.prepare('SELECT hostname, verification_status, verified_at IS NOT NULL AS verified, retired_at, access_scope FROM domains ORDER BY hostname').all(),
    tokenRows(),
  ])
  return JSON.stringify({ bindings: bindings.results, settings: settings.results, domains: domains.results, tokens })
}

async function tokenRows() {
  const tables = await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'
    AND name IN ('subscription_tokens', 'p5_membership_tokens') ORDER BY name`).all<{ name: string }>()
  const rows = []
  for (const table of tables.results) {
    const listed = await db.prepare(`SELECT * FROM ${table.name} ORDER BY 1`).all()
    rows.push({ name: table.name, rows: listed.results })
  }
  return rows
}

async function markVerified(hostname: string) {
  const now = '2026-06-01T00:00:00.000Z'
  await db.prepare(`UPDATE domains SET verification_status = 'verified', verified_at = ?, verification_method = 'http'
    WHERE hostname = ?`).bind(now, hostname).run()
}

beforeEach(async () => {
  await emptyDatabase(db)
  await applyMigrations(db)
  await applySiteMigration()
  await setupAdmin()
  admin = await login()
})

it('rejects blocked resolutions and never opens a socket', async () => {
  const blocked = [
    '127.0.0.1', '0.0.0.0', '10.1.1.1', '172.16.0.1', '192.168.1.1', '169.254.169.254',
    '100.100.100.200', '192.0.2.1', '198.51.100.1', '203.0.113.1', '198.18.0.1',
    '::1', 'fe80::1', 'fd00:ec2::254', '2001:db8::1', '::ffff:127.0.0.1', 'not-an-ip',
  ]
  for (const address of blocked) expect(isBlockedAddress(address), address).toBe(true)
  expect(assessResolution([])).toEqual({ ok: false, reason: 'UNRESOLVED' })
  expect(assessResolution(['1.1.1.1', '10.0.0.1'])).toEqual({ ok: false, reason: 'SSRF_BLOCKED' })
  expect(assessResolution(['1.1.1.1', '8.8.8.8'])).toEqual({ ok: true })

  let called = false
  const fetchImpl: typeof fetch = async () => {
    called = true
    throw new Error('outbound fetch')
  }
  for (const addresses of [['127.0.0.1'], ['169.254.169.254'], ['1.1.1.1', '192.168.0.1'], ['8.8.8.8']]) {
    const result = await runActiveProbe({ hostname: 'customer.example', addresses, fetchImpl })
    expect(result.ok).toBe(false)
    expect(called).toBe(false)
  }
  expect((await runActiveProbe({ hostname: 'customer.example', addresses: ['8.8.8.8'], fetchImpl })).reason).toBe('PROBE_UNSAFE')

  const calls: string[] = []
  await expect(resolveTxt('evil.example', async (input) => {
    calls.push(String(input))
    throw new Error('should not query')
  })).rejects.toThrow(/unexpected/i)
  expect(calls).toEqual([])

  const name = txtRecordName('panel.example.com')
  const url = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=TXT`
  const seen: string[] = []
  const records = await resolveTxt(name, async (input) => {
    seen.push(String(input))
    const body = JSON.stringify({ Answer: [{ data: '"subpanel-verify=abcdefghijklmnopqrstuvwxyz0123456789ABCDE-_ab"' }] })
    const response = new Response(body, { status: 200, headers: { 'content-type': 'application/dns-json' } })
    Object.defineProperty(response, 'url', { value: url })
    return response
  })
  expect(seen).toEqual([url])
  expect(records[0]).toContain('subpanel-verify=')
  expect(platformDomainAdapter({}).available).toBe(false)
  expect(await platformDomainAdapter({}).listHostnames()).toEqual([])
})

it('verifies DNS TXT and platform ownership without enabling on failure', async () => {
  const service = new DomainService(db)
  const panel = await service.create('panel', { hostname: 'dns.example.com' })
  const issued = await issueDomainChallenge(db, 'panel', panel.id, 'dns_txt')
  expect(issued.recordName).toBe('_subpanel-challenge.dns.example.com')
  const proof = await createDomainProof(env, 'dns.example.com', issued.nonce)
  expect(proof).not.toBeNull()
  const mismatch = await verifyDomain(env, 'panel', panel.id, { proof: proof! }, {
    resolveTxt: async () => ['subpanel-verify=abcdefghijklmnopqrstuvwxyz0123456789ABCDE-_no'],
  })
  expect(mismatch.failure).toBe('DNS_MISMATCH')
  expect(mismatch.domain.enabled).toBe(false)
  expect(mismatch.domain.verificationStatus).toBe('failed')

  const again = await issueDomainChallenge(db, 'panel', panel.id, 'dns_txt')
  const againProof = await createDomainProof(env, 'dns.example.com', again.nonce)
  const timedOut = await verifyDomain(env, 'panel', panel.id, { proof: againProof! }, {
    resolveTxt: async () => { throw new Error('resolver down') },
  })
  expect(timedOut.failure).toBe('TIMEOUT')
  expect(timedOut.domain.enabled).toBe(false)

  const third = await issueDomainChallenge(db, 'panel', panel.id, 'dns_txt')
  const thirdProof = await createDomainProof(env, 'dns.example.com', third.nonce)
  const verified = await verifyDomain(env, 'panel', panel.id, { proof: thirdProof! }, {
    resolveTxt: async () => [third.recordValue!],
  })
  expect(verified.failure).toBeNull()
  expect(verified.domain).toMatchObject({ verificationStatus: 'verified', verificationMethod: 'dns_txt', enabled: false })

  const platform = await service.create('panel', { hostname: 'platform.example.com' })
  const denied = await issueDomainChallenge(db, 'panel', platform.id, 'platform')
  const deniedProof = await createDomainProof(env, 'platform.example.com', denied.nonce)
  const platformDenied = await verifyDomain(env, 'panel', platform.id, { proof: deniedProof! }, {
    confirmPlatform: async () => false,
  })
  expect(platformDenied.failure).toBe('PLATFORM_DENIED')
  expect(platformDenied.domain.enabled).toBe(false)

  const allowed = await issueDomainChallenge(db, 'panel', platform.id, 'platform')
  const allowedProof = await createDomainProof(env, 'platform.example.com', allowed.nonce)
  const platformOk = await verifyDomain(env, 'panel', platform.id, { proof: allowedProof! }, {
    confirmPlatform: async (hostname) => hostname === 'platform.example.com',
  })
  expect(platformOk.failure).toBeNull()
  expect(platformOk.domain.verificationMethod).toBe('platform')

  const inventory = await fetchApi('/api/admin/system/domains/platform-inventory', withCookie(admin))
  expect(inventory.status).toBe(200)
  expect(await inventory.json()).toEqual({ available: false, hostnames: [] })
  expect(inventory.headers.get('access-control-allow-origin')).toBeNull()
})

it('keeps a failed health check from disabling a domain', async () => {
  const service = new DomainService(db)
  const before = await service.get('panel', 'dom_panel_primary')
  const checked = await service.check('panel', 'dom_panel_primary', async () => ['127.0.0.1', '1.1.1.1'])
  expect(checked.enabled).toBe(before.enabled)
  expect(checked.verificationStatus).toBe(before.verificationStatus)
  expect(checked.lastCheckResult).toBe('SSRF_BLOCKED')
  const publicDns = await service.check('panel', 'dom_panel_primary', async () => ['1.1.1.1'])
  expect(publicDns.enabled).toBe(true)
  expect(publicDns.verificationStatus).toBe('verified')
  expect(publicDns.lastCheckResult).toBe('DNS_PUBLIC')
})

it('rejects illegal and unverified domains and blocks the last usable role', async () => {
  const created = await fetchApi('/api/admin/system/domains/panel', jsonRequest({ hostname: 'https://bad.example/path' }, { method: 'POST', headers: { cookie: admin } }))
  expect(created.status).toBe(400)
  const service = new DomainService(db)
  const pending = await service.create('panel', { hostname: 'pending.example.com' })
  const enable = await fetchApi(`/api/admin/system/domains/panel/${pending.id}`, jsonRequest({ enabled: true }, { method: 'PATCH', headers: { cookie: admin } }))
  expect(enable.status).toBe(409)
  expect(await enable.json()).toMatchObject({ error: { code: 'NOT_VERIFIED' } })
  const primary = await fetchApi('/api/admin/system/domains/panel/dom_panel_primary', withCookie(admin, { method: 'DELETE', headers: { origin: TEST_ORIGIN } }))
  expect(primary.status).toBe(409)
  expect(await primary.json()).toMatchObject({ error: { code: 'PRIMARY_PROTECTED' } })
  const disablePrimary = await fetchApi('/api/admin/system/domains/panel/dom_panel_primary', jsonRequest({ enabled: false }, { method: 'PATCH', headers: { cookie: admin } }))
  expect(disablePrimary.status).toBe(409)

  await markVerified('pending.example.com')
  await service.update('panel', pending.id, { enabled: true })
  await db.prepare("UPDATE domain_bindings SET enabled = 0, is_primary = 0 WHERE id = 'dom_panel_primary'").run()
  await expect(service.delete('panel', pending.id)).rejects.toMatchObject({ status: 409, code: 'LAST_DOMAIN_REQUIRED' })
  await expect(service.retire('subscription', 'dom_sub_primary')).rejects.toMatchObject({ code: 'PRIMARY_PROTECTED' })
})

it('requires a replacement-host ticket before deleting the current host', async () => {
  const service = new DomainService(db)
  const spare = await service.create('panel', { hostname: 'spare.example.com' })
  await markVerified('spare.example.com')
  await service.update('panel', spare.id, { enabled: true })
  await expect(service.delete('panel', spare.id, { requestHost: 'spare.example.com' })).rejects.toMatchObject({ code: 'CURRENT_HOST_PROTECTED' })
  const { sessionKey } = await getOrCreateCryptoMaterial(env.DATA)
  await expect(service.issueRemovalTicket(sessionKey, 'usr_1', 'panel', spare.id, 'spare.example.com')).rejects.toMatchObject({ code: 'USE_REPLACEMENT_HOST' })
  const ticket = await service.issueRemovalTicket(sessionKey, 'usr_1', 'panel', spare.id, 'sub.warp.dpdns.org')
  await expect(service.delete('panel', 'dom_panel_primary', {
    requestHost: 'sub.warp.dpdns.org', ticket: ticket.ticket, adminId: 'usr_1', sessionKey,
  })).rejects.toMatchObject({ code: 'PRIMARY_PROTECTED' })
  await service.delete('panel', spare.id, {
    requestHost: 'spare.example.com', ticket: ticket.ticket, adminId: 'usr_1', sessionKey,
  })
  await expect(service.get('panel', spare.id)).rejects.toMatchObject({ status: 404 })
})

it('enforces access scope on the server', async () => {
  const service = new DomainService(db)
  const panel = await service.create('panel', { hostname: 'scope.example.com' })
  const subscription = await service.create('subscription', { hostname: 'scope.example.com' })
  await markVerified('scope.example.com')
  await expect(service.setAccessScope('panel', 'dom_panel_primary', 'subscription')).rejects.toMatchObject({ code: 'SCOPE_MISMATCH' })
  await service.setAccessScope('panel', panel.id, 'subscription')
  await expect(service.update('panel', panel.id, { enabled: true })).rejects.toMatchObject({ code: 'SCOPE_MISMATCH' })
  await service.update('subscription', subscription.id, { enabled: true })
  await putDomainRestrictionEnabled(db, true)
  invalidateGateCache(db)
  const panelDenied = await fetchHost('scope.example.com', '/login')
  expect(panelDenied.status).toBe(404)
  expect(await panelDenied.json()).toMatchObject({ error: { code: 'DOMAIN_NOT_ALLOWED' } })
  const subscriptionAllowed = await fetchHost('scope.example.com', '/sub/scope-token')
  expect(subscriptionAllowed.headers.get('location')).toBeNull()
  expect(await subscriptionAllowed.json()).not.toMatchObject({ error: { code: 'DOMAIN_NOT_ALLOWED' } })

  const retired = await service.create('panel', { hostname: 'retired.example.com' })
  await markVerified('retired.example.com')
  await service.update('panel', retired.id, { enabled: true })
  await service.retire('panel', retired.id)
  await expect(service.update('panel', retired.id, { enabled: true })).rejects.toMatchObject({ code: 'DOMAIN_RETIRED' })
  invalidateGateCache(db)
  const retiredHost = await fetchHost('retired.example.com', '/login')
  expect(await retiredHost.json()).toMatchObject({ error: { code: 'DOMAIN_NOT_ALLOWED' } })
})

it('commits domain roles atomically and leaves tokens and old links alone', async () => {
  expect(safeRedirectTarget('//evil.example')).toBeNull()
  expect(safeRedirectTarget('https://evil.example/phish')).toBeNull()
  const service = new DomainService(db)
  const urls = new SiteUrlService(db)
  const beforeTokens = await tokenRows()
  const originalSubscription = await urls.subscriptionUrl('/s/token-1')
  expect(originalSubscription).toBe('https://sub.warp.dpdns.org/s/token-1')

  const nextPanel = await service.create('panel', { hostname: 'primary.example.com' })
  const nextSub = await service.create('subscription', { hostname: 'sub.example.com' })
  const spareSub = await service.create('subscription', { hostname: 'old-sub.example.com' })
  await markVerified('primary.example.com')
  await markVerified('sub.example.com')
  await markVerified('old-sub.example.com')
  await service.update('panel', nextPanel.id, { enabled: true })
  await service.update('subscription', nextSub.id, { enabled: true })
  await service.update('subscription', spareSub.id, { enabled: true })

  const version = (await db.prepare("SELECT version FROM site_settings WHERE id = 'default'").first<{ version: number }>())!.version
  const enabledIds = ['dom_panel_primary', 'dom_sub_primary', nextPanel.id, nextSub.id, spareSub.id]
  const pending = await service.create('panel', { hostname: 'still-pending.example.com' })
  const beforeBad = await snapshot()
  const rejected = await fetchApi('/api/admin/system/domains/configuration', jsonRequest({
    version, enabledIds: [...enabledIds, pending.id], primaryDomainId: nextPanel.id, subscriptionDomainId: nextSub.id,
  }, { method: 'PATCH', headers: { cookie: admin } }))
  expect(rejected.status).toBe(409)
  expect(await snapshot()).toBe(beforeBad)

  const swapped = await fetchApi('/api/admin/system/domains/configuration', jsonRequest({
    version, enabledIds, primaryDomainId: nextSub.id, subscriptionDomainId: nextPanel.id,
  }, { method: 'PATCH', headers: { cookie: admin } }))
  expect(swapped.status).toBe(409)
  expect(await snapshot()).toBe(beforeBad)

  await service.setPrimary('panel', nextPanel.id)
  expect(await urls.subscriptionUrl('/s/token-1')).toBe(originalSubscription)
  expect(await tokenRows()).toEqual(beforeTokens)

  const current = (await db.prepare("SELECT version FROM site_settings WHERE id = 'default'").first<{ version: number }>())!.version
  const configured = await fetchApi('/api/admin/system/domains/configuration', jsonRequest({
    version: current,
    enabledIds,
    primaryDomainId: nextPanel.id,
    subscriptionDomainId: nextSub.id,
  }, { method: 'PATCH', headers: { cookie: admin } }))
  expect(configured.status).toBe(200)
  const body = await configured.json<{ version: number; warnings: string[]; primarySubscriptionDomainId: string }>()
  expect(body.primarySubscriptionDomainId).toBe(nextSub.id)
  expect(body.warnings).toEqual([])
  expect(await urls.subscriptionUrl('/s/token-1')).toBe('https://sub.example.com/s/token-1')
  expect(await new SiteUrlService(db).panelUrl('/login')).toBe('https://primary.example.com/login')
  expect(await tokenRows()).toEqual(beforeTokens)

  const dropVersion = body.version
  const beforeDrop = await snapshot()
  const stale = await fetchApi('/api/admin/system/domains/configuration', jsonRequest({
    version: dropVersion - 1,
    enabledIds: [nextPanel.id, nextSub.id],
    primaryDomainId: nextPanel.id,
    subscriptionDomainId: nextSub.id,
  }, { method: 'PATCH', headers: { cookie: admin } }))
  expect(stale.status).toBe(409)
  expect(await snapshot()).toBe(beforeDrop)

  await putDomainRestrictionEnabled(db, true)
  invalidateGateCache(db)
  const oldLink = await fetchHost('sub.warp.dpdns.org', '/s/token-1')
  const newLink = await fetchHost('sub.example.com', '/s/token-1')
  expect(oldLink.headers.get('location')).toBeNull()
  expect(newLink.headers.get('location')).toBeNull()
  expect(await oldLink.json()).not.toMatchObject({ error: { code: 'DOMAIN_NOT_ALLOWED' } })
  expect(await newLink.json()).not.toMatchObject({ error: { code: 'DOMAIN_NOT_ALLOWED' } })
  await putDomainRestrictionEnabled(db, false)
  invalidateGateCache(db)

  const dropped = await fetchApi('/api/admin/system/domains/configuration', jsonRequest({
    version: dropVersion,
    enabledIds: [nextPanel.id, nextSub.id],
    primaryDomainId: nextPanel.id,
    subscriptionDomainId: nextSub.id,
  }, { method: 'PATCH', headers: { cookie: admin } }))
  expect(dropped.status).toBe(200)
  expect((await dropped.json<{ warnings: string[] }>()).warnings).toContain('SUBSCRIPTION_CLIENTS_MAY_NEED_UPDATE')
  await putDomainRestrictionEnabled(db, true)
  invalidateGateCache(db)
  const retiredLink = await fetchHost('sub.warp.dpdns.org', '/s/token-1')
  expect(await retiredLink.json()).toMatchObject({ error: { code: 'DOMAIN_NOT_ALLOWED' } })
  expect(retiredLink.headers.get('location')).toBeNull()
  expect((await fetchHost('sub.example.com', '/s/token-1')).headers.get('location')).toBeNull()
  expect(await tokenRows()).toEqual(beforeTokens)

  const rollback = await db.batch([
    db.prepare("UPDATE site_settings SET site_name = 'partial' WHERE id = 'default'"),
    db.prepare("UPDATE site_settings SET version = 0 WHERE id = 'default'"),
  ]).then(() => 'committed', () => 'aborted')
  expect(rollback).toBe('aborted')
  expect(await db.prepare("SELECT site_name FROM site_settings WHERE id = 'default'").first()).not.toEqual({ site_name: 'partial' })
})

it('keeps one consistent role pair when two configurations race', async () => {
  const service = new DomainService(db)
  const panelB = await service.create('panel', { hostname: 'race-panel.example.com' })
  const subB = await service.create('subscription', { hostname: 'race-sub.example.com' })
  await markVerified('race-panel.example.com')
  await markVerified('race-sub.example.com')
  await service.update('panel', panelB.id, { enabled: true })
  await service.update('subscription', subB.id, { enabled: true })
  const version = (await db.prepare("SELECT version FROM site_settings WHERE id = 'default'").first<{ version: number }>())!.version
  const enabledIds = ['dom_panel_primary', 'dom_sub_primary', panelB.id, subB.id]
  const [first, second] = await Promise.allSettled([
    service.configure('usr_1', { version, enabledIds, primaryDomainId: 'dom_panel_primary', subscriptionDomainId: 'dom_sub_primary' }),
    service.configure('usr_1', { version, enabledIds, primaryDomainId: panelB.id, subscriptionDomainId: subB.id }),
  ])
  expect([first, second].filter((result) => result.status === 'fulfilled')).toHaveLength(1)
  expect([first, second].filter((result) => result.status === 'rejected')).toHaveLength(1)
  const panelPrimary = await db.prepare("SELECT id FROM domain_bindings WHERE purpose = 'panel' AND is_primary = 1").all<{ id: string }>()
  const subPrimary = await db.prepare("SELECT id FROM domain_bindings WHERE purpose = 'subscription' AND is_primary = 1").all<{ id: string }>()
  expect(panelPrimary.results).toHaveLength(1)
  expect(subPrimary.results).toHaveLength(1)
  const settings = await db.prepare(`SELECT primary_domain_id, subscription_domain_id, version
    FROM site_settings WHERE id = 'default'`).first<{ primary_domain_id: string; subscription_domain_id: string; version: number }>()
  expect(settings).toMatchObject({
    primary_domain_id: panelPrimary.results[0].id,
    subscription_domain_id: subPrimary.results[0].id,
    version: version + 1,
  })
})

it('rejects a forged origin and a forged proxy, and keeps cookies host-only', async () => {
  const forged = await fetchApi('/api/admin/system/domains/panel', jsonRequest(
    { hostname: 'csrf.example.com' },
    { headers: { cookie: admin, origin: 'https://sub.warp.dpdns.org' } },
  ))
  expect(forged.status).toBe(403)
  expect(await forged.json()).toMatchObject({ error: { code: 'ORIGIN_REQUIRED' } })
  const listed = await fetchApi('/api/admin/system/domains', withCookie(admin))
  expect(listed.headers.get('access-control-allow-origin')).toBeNull()

  const settings = await fetchApi('/api/admin/site/settings', withCookie(admin))
  const version = (await settings.json<{ settings: { version: number } }>()).settings.version
  const badProxy = await fetchApi('/api/admin/site/settings', jsonRequest({
    trustedProxies: ['10.0.0.0/8'], version,
  }, { method: 'PATCH', headers: { cookie: admin } }))
  expect(badProxy.status).toBe(400)
  const saved = await fetchApi('/api/admin/site/settings', jsonRequest({
    trustedProxies: ['192.0.2.10', '192.0.2.10'], version,
  }, { method: 'PATCH', headers: { cookie: admin } }))
  expect(saved.status).toBe(200)
  expect(await saved.json()).toMatchObject({ settings: { trustedProxies: ['192.0.2.10'] } })

  await putDomainRestrictionEnabled(db, true)
  invalidateGateCache(db)
  const spoofed = await exports.default.fetch(`${TEST_ORIGIN}/api/account/subscription-platforms`, {
    headers: { 'x-forwarded-host': 'sub.warp.dpdns.org', 'cf-connecting-ip': '198.51.100.9' },
  })
  expect(await spoofed.json()).toMatchObject({ error: { code: 'DOMAIN_NOT_ALLOWED' } })
  const trusted = await exports.default.fetch(`${TEST_ORIGIN}/api/account/subscription-platforms`, {
    headers: { cookie: admin, 'x-forwarded-host': 'sub.warp.dpdns.org', 'cf-connecting-ip': '192.0.2.10' },
  })
  expect(trusted.status).toBe(200)

  const cleared = await fetchHost('sub.warp.dpdns.org', '/api/admin/site/settings', jsonRequest({
    trustedProxies: [], version: version + 1,
  }, { method: 'PATCH', headers: { cookie: admin, origin: 'https://sub.warp.dpdns.org' } }))
  expect(cleared.status).toBe(200)
  expect(await cleared.json()).toMatchObject({ settings: { trustedProxies: [] } })

  const loginResponse = await fetchHost('sub.warp.dpdns.org', '/api/login', jsonRequest({
    username: 'admin', password: 'correct horse battery staple',
  }, { headers: { origin: 'https://sub.warp.dpdns.org' } }))
  const cookie = loginResponse.headers.get('set-cookie') ?? ''
  expect(cookie).toContain('HttpOnly')
  expect(cookie).toContain('Secure')
  expect(cookie).toMatch(/SameSite=Lax/i)
  expect(cookie).not.toMatch(/domain=/i)
})
