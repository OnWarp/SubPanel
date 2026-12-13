import { env, exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { adminActionRegistry } from '../../../worker/admin/actions/catalog'
import { ACCOUNTS_D1_READY_KEY, markModuleReady } from '../../../worker/db/module-switch'
import { hashPassword } from '../../../worker/accounts/password'
import { readAccounts } from '../../../worker/accounts/repository'
import { writeAccountsSnapshot as writeAccounts } from '../../../worker/migration/accounts'
import {
  bumpUserSessionVersionRow, hasOtherActiveAdmin, restoreUserRow, softDeleteUserRow, updateUserPasswordRow,
} from '../../../worker/accounts/user-mutations'
import { resolveTelegramWebhookUrl } from '../../../worker/notifications/core/telegram-provider'
import type { AccountUser } from '../../../worker/accounts/schema'
import { applyMigrations, splitSqlStatements } from './d1'
import siteSettingsSql from '../../../migrations/0051_site_settings.sql?raw'
import {
  ADMIN_PASSWORD, createFixtureAccount, jsonRequest, login, resetData, setupAdmin, TEST_ORIGIN, withCookie,
} from './helpers'

const NOW = '2026-01-01T00:00:00.000Z'
const fetchApi = (path: string, init: RequestInit = {}) => exports.default.fetch(`${TEST_ORIGIN}${path}`, init)
const adminDelete = (cookie: string, id: string) =>
  fetchApi(`/api/admin/users/${id}`, withCookie(cookie, { method: 'DELETE', headers: { origin: TEST_ORIGIN } }))
const adminPost = (cookie: string, id: string, action: string) =>
  fetchApi(`/api/admin/users/${id}/${action}`, withCookie(cookie, jsonRequest({}, { method: 'POST' })))

interface UserRow {
  id: string
  username: string
  role: string
  enabled: number
  password_hash: string
  session_version: number
  deleted_at: string | null
  updated_at: string
}

const userRow = (id: string) => env.DB.prepare(
  'SELECT id, username, role, enabled, password_hash, session_version, deleted_at, updated_at FROM users WHERE id=?',
).bind(id).first<UserRow>()

const accountsRevision = async () => {
  const row = await env.DB.prepare("SELECT value FROM system_settings WHERE key='accounts_revision'").first<{ value: string }>()
  return row?.value ?? null
}

async function createUser(username: string, password: string, role: 'admin' | 'user' = 'user'): Promise<AccountUser> {
  const accounts = await readAccounts(env)
  const now = new Date().toISOString()
  const user: AccountUser = {
    id: `usr_${accounts.nextUserId}`, username, role, enabled: true,
    password: await hashPassword(password), sessionVersion: 0, deletedAt: null,
    email: null, emailNormalized: null, emailVerifiedAt: null,
    createdAt: now, updatedAt: now,
  }
  await writeAccounts(env, { ...accounts, nextUserId: accounts.nextUserId + 1, users: [...accounts.users, user] }, now)
  return user
}

// Migration 0007 seeds sub.warp.dpdns.org as a verified primary panel domain;
// tests that need a different state clear it first.
async function clearPanelDomains() {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM domain_bindings'),
    env.DB.prepare('DELETE FROM domains'),
    env.DB.prepare(`UPDATE site_settings SET primary_domain_id = NULL WHERE id = 'default'`),
  ])
}

async function seedVerifiedPanelDomain(hostname: string, protocol: 'http' | 'https' = 'https') {
  await clearPanelDomains()
  // N09: the webhook requires a *fresh* verification, so verified_at must be
  // within the freshness window of the actual current time.
  const freshNow = new Date().toISOString()
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO domains (id, hostname, verification_status, verified_at, last_checked_at, created_at, updated_at)
      VALUES ('dom_sec', ?, 'verified', ?, ?, ?, ?)`).bind(hostname, freshNow, freshNow, freshNow, freshNow),
    env.DB.prepare(`INSERT INTO domain_bindings (id, domain_id, purpose, enabled, is_primary, created_at, updated_at)
      VALUES ('dom_sec_panel', 'dom_sec', 'panel', 1, 1, ?, ?)`).bind(NOW, NOW),
    env.DB.prepare(`UPDATE site_settings SET protocol = ?, primary_domain_id = 'dom_sec_panel' WHERE id = 'default'`).bind(protocol),
  ])
}

const setTelegramSecrets = (withSecrets: boolean) => {
  const mutable = env as unknown as Record<string, unknown>
  if (withSecrets) {
    mutable.TELEGRAM_BOT_TOKEN = '123456789:AAE_test_bot_token'
    mutable.TELEGRAM_WEBHOOK_SECRET = 'test-webhook-secret-0123456789'
  } else {
    delete mutable.TELEGRAM_BOT_TOKEN
    delete mutable.TELEGRAM_WEBHOOK_SECRET
  }
}

beforeEach(async () => {
  await applyMigrations()
  await env.DB.batch(splitSqlStatements(siteSettingsSql).map(statement => env.DB.prepare(statement)))
  await resetData()
  await markModuleReady(env.DB, ACCOUNTS_D1_READY_KEY, NOW)
  await setupAdmin()
  setTelegramSecrets(false)
})

describe('F01: single-row conditional account updates', () => {
  it('password change touches only the target row and revokes prior sessions', async () => {
    await createUser('alice', 'alice password 1')
    await createUser('bob', 'bob password 123')
    const alice = (await readAccounts(env)).users.find(u => u.username === 'alice')!
    const bobRowBefore = await env.DB.prepare(
      'SELECT id, username, role, enabled, password_hash, session_version, deleted_at, updated_at FROM users WHERE username=?',
    ).bind('bob').first<UserRow>()
    const revisionBefore = await accountsRevision()
    const firstCookie = await login('alice', 'alice password 1')
    const secondCookie = await login('alice', 'alice password 1')

    const response = await fetchApi('/api/account/password', withCookie(firstCookie,
      jsonRequest({ currentPassword: 'alice password 1', newPassword: 'alice new password 2' })))
    expect(response.status).toBe(200)

    const aliceAfter = await userRow(alice.id)
    expect(aliceAfter!.session_version).toBe(1)
    expect(aliceAfter!.password_hash).not.toBe((await env.DB.prepare('SELECT password_hash FROM users WHERE username=?').bind('bob').first<{ password_hash: string }>())!.password_hash)
    // Bob's row is byte-identical: no whole-snapshot write happened.
    expect(await env.DB.prepare(
      'SELECT id, username, role, enabled, password_hash, session_version, deleted_at, updated_at FROM users WHERE username=?',
    ).bind('bob').first<UserRow>()).toEqual(bobRowBefore)
    // The accounts snapshot revision is not bumped by single-row updates.
    expect(await accountsRevision()).toBe(revisionBefore)

    expect((await fetchApi('/api/account', withCookie(firstCookie))).status).toBe(401)
    expect((await fetchApi('/api/account', withCookie(secondCookie))).status).toBe(401)
    await expect(login('alice', 'alice new password 2')).resolves.toContain('subpanel_session=')
    await expect(login('alice', 'alice password 1')).rejects.toThrow('Login failed with 401')
  })

  it('concurrent password change and admin disable never roll each other back', async () => {
    await createUser('alice', 'alice password 1')
    await createUser('bob', 'bob password 123')
    const accounts = await readAccounts(env)
    const alice = accounts.users.find(u => u.username === 'alice')!
    const bob = accounts.users.find(u => u.username === 'bob')!
    const adminCookie = await login()
    const aliceCookie = await login('alice', 'alice password 1')

    const [passwordResult, disableResult] = await Promise.all([
      fetchApi('/api/account/password', withCookie(aliceCookie,
        jsonRequest({ currentPassword: 'alice password 1', newPassword: 'alice new password 2' }))),
      fetchApi(`/api/admin/users/${bob.id}`, withCookie(adminCookie, jsonRequest({ enabled: false }, { method: 'PATCH' }))),
    ])
    expect(passwordResult.status).toBe(200)
    expect(disableResult.status).toBe(200)

    const aliceRow = await userRow(alice.id)
    const bobRow = await userRow(bob.id)
    expect(aliceRow!.enabled).toBe(1)
    expect(aliceRow!.session_version).toBe(1)
    expect(bobRow!.enabled).toBe(0)
    // Alice's new password is live and her old session is revoked.
    await expect(login('alice', 'alice new password 2')).resolves.toContain('subpanel_session=')
    expect((await fetchApi('/api/account', withCookie(aliceCookie))).status).toBe(401)
    // No snapshot write: revision untouched, user count unchanged.
    expect(await env.DB.prepare('SELECT count(*) AS c FROM users').first<{ c: number }>()).toMatchObject({ c: 3 })
  })

  it('logout-all revokes only the caller sessions', async () => {
    await createUser('alice', 'alice password 1')
    await createUser('bob', 'bob password 123')
    const aliceCookie = await login('alice', 'alice password 1')
    const bobCookie = await login('bob', 'bob password 123')
    const accounts = await readAccounts(env)
    const alice = accounts.users.find(u => u.username === 'alice')!
    const bob = accounts.users.find(u => u.username === 'bob')!

    const response = await fetchApi('/api/account/logout-all', withCookie(aliceCookie, jsonRequest({})))
    expect(response.status).toBe(200)
    expect((await fetchApi('/api/account', withCookie(aliceCookie))).status).toBe(401)
    expect((await fetchApi('/api/account', withCookie(bobCookie))).status).toBe(200)
    expect((await userRow(alice.id))!.session_version).toBe(1)
    expect((await userRow(bob.id))!.session_version).toBe(0)
  })

  it('recycle and restore are single-row conditional updates; concurrent recycle loses safely', async () => {
    await createUser('bob', 'bob password 123')
    const bob = (await readAccounts(env)).users.find(u => u.username === 'bob')!
    const adminCookie = await login()
    const bobCookie = await login('bob', 'bob password 123')

    const [first, second] = await Promise.all([adminDelete(adminCookie, bob.id), adminDelete(adminCookie, bob.id)])
    expect([first.status, second.status].sort()).toEqual([200, 409])

    const recycled = await userRow(bob.id)
    expect(recycled!.deleted_at).not.toBeNull()
    expect(recycled!.session_version).toBe(1)
    expect((await fetchApi('/api/account', withCookie(bobCookie))).status).toBe(401)

    const restored = await adminPost(adminCookie, bob.id, 'restore')
    expect(restored.status).toBe(200)
    const after = await userRow(bob.id)
    expect(after!.deleted_at).toBeNull()
    expect(after!.session_version).toBe(2)
  })

  it('row-level guards reject stale versions and wrong states', async () => {
    const bob = await createUser('bob', 'bob password 123')
    const password = await hashPassword('bob new password 9')
    const now = new Date().toISOString()

    // Stale expected version -> no write.
    const stale = await updateUserPasswordRow(env.DB, {
      userId: bob.id, expectedSessionVersion: bob.sessionVersion + 5, password, now,
    })
    expect(stale.meta.changes).toBe(0)
    // Correct version -> exactly one row.
    const ok = await updateUserPasswordRow(env.DB, {
      userId: bob.id, expectedSessionVersion: bob.sessionVersion, password, now,
    })
    expect(ok.meta.changes).toBe(1)
    // Version was incremented by SQL: repeating the same expectation fails.
    const repeated = await updateUserPasswordRow(env.DB, {
      userId: bob.id, expectedSessionVersion: bob.sessionVersion, password, now,
    })
    expect(repeated.meta.changes).toBe(0)
    // Soft-deleted rows reject the session bump and restore requires deletion.
    await softDeleteUserRow(env.DB, { userId: bob.id, expectedSessionVersion: 1, now })
    expect((await bumpUserSessionVersionRow(env.DB, { userId: bob.id, expectedSessionVersion: 2, now })).meta.changes).toBe(0)
    const restoreStale = await restoreUserRow(env.DB, { userId: bob.id, expectedSessionVersion: 1, now })
    expect(restoreStale.meta.changes).toBe(0)
    const restoreOk = await restoreUserRow(env.DB, { userId: bob.id, expectedSessionVersion: 2, now })
    expect(restoreOk.meta.changes).toBe(1)
  })
})

describe('F02: last active administrator protection', () => {
  it('the single production admin cannot be disabled, demoted or recycled', async () => {
    const adminCookie = await login()
    expect((await fetchApi('/api/admin/users/usr_1', withCookie(adminCookie, jsonRequest({ enabled: false }, { method: 'PATCH' })))).status).toBe(409)
    const demote = await fetchApi('/api/admin/users/usr_1', withCookie(adminCookie, jsonRequest({ role: 'user' }, { method: 'PATCH' })))
    expect(demote.status).toBe(409)
    expect((await demote.json() as { error: { code: string } }).error.code).toBe('LAST_ADMIN')
    expect((await adminDelete(adminCookie, 'usr_1')).status).toBe(409)

    const row = await userRow('usr_1')
    expect(row).toMatchObject({ role: 'admin', enabled: 1, deleted_at: null })
    expect(await hasOtherActiveAdmin(env.DB, 'usr_1')).toBe(false)
    // The admin is not locked out: password change still works.
    const firstCookie = await login()
    const change = await fetchApi('/api/account/password', withCookie(firstCookie,
      jsonRequest({ currentPassword: ADMIN_PASSWORD, newPassword: 'admin new password 7' })))
    expect(change.status).toBe(200)
  })

  it('a disabled administrator is not a last-admin fallback', async () => {
    const alice = await createUser('alice', 'alice password 1')
    const adminCookie = await login()
    // Promote alice; further admin calls go through alice's own session so a
    // later disable of usr_1 cannot invalidate the cookie mid-test.
    expect((await fetchApi(`/api/admin/users/${alice.id}`, withCookie(adminCookie, jsonRequest({ role: 'admin' }, { method: 'PATCH' })))).status).toBe(200)
    const aliceCookie = await login('alice', 'alice password 1')
    // Disable the original admin: alice is now the only active admin.
    expect((await fetchApi('/api/admin/users/usr_1', withCookie(aliceCookie, jsonRequest({ enabled: false }, { method: 'PATCH' })))).status).toBe(200)
    expect(await hasOtherActiveAdmin(env.DB, 'usr_1')).toBe(true)

    // The remaining active admin cannot be disabled, demoted or recycled.
    const disableAlice = await fetchApi(`/api/admin/users/${alice.id}`, withCookie(aliceCookie, jsonRequest({ enabled: false }, { method: 'PATCH' })))
    expect(disableAlice.status).toBe(409)
    expect((await disableAlice.json() as { error: { code: string } }).error.code).toBe('LAST_ADMIN')
    const demoteAlice = await fetchApi(`/api/admin/users/${alice.id}`, withCookie(aliceCookie, jsonRequest({ role: 'user' }, { method: 'PATCH' })))
    expect(demoteAlice.status).toBe(409)
    expect((await adminDelete(aliceCookie, alice.id)).status).toBe(409)

    // Re-enable usr_1: two active admins again, so alice can be recycled, then usr_1 is protected.
    expect((await fetchApi('/api/admin/users/usr_1', withCookie(aliceCookie, jsonRequest({ enabled: true }, { method: 'PATCH' })))).status).toBe(200)
    const adminCookie2 = await login()
    expect((await adminDelete(adminCookie2, alice.id)).status).toBe(200)
    const recycleLast = await adminDelete(adminCookie2, 'usr_1')
    expect(recycleLast.status).toBe(409)
    expect((await recycleLast.json() as { error: { code: string } }).error.code).toBe('LAST_ADMIN')
    expect(await hasOtherActiveAdmin(env.DB, 'usr_1')).toBe(false)
  })

  it('concurrent disable of the last two admins lets exactly one through', async () => {
    const alice = await createUser('alice', 'alice password 1')
    const adminCookie = await login()
    await fetchApi(`/api/admin/users/${alice.id}`, withCookie(adminCookie, jsonRequest({ role: 'admin' }, { method: 'PATCH' })))
    const aliceCookie = await login('alice', 'alice password 1')
    const accounts = await readAccounts(env)
    const aliceId = accounts.users.find(u => u.username === 'alice')!.id

    // Each request carries its own target's cookie, so exactly one of the two
    // writes can pass the in-statement last-admin guard.
    const [first, second] = await Promise.all([
      fetchApi('/api/admin/users/usr_1', withCookie(adminCookie, jsonRequest({ enabled: false }, { method: 'PATCH' }))),
      fetchApi(`/api/admin/users/${aliceId}`, withCookie(aliceCookie, jsonRequest({ enabled: false }, { method: 'PATCH' }))),
    ])
    const statuses = [first.status, second.status].sort()
    expect(statuses).toEqual([200, 409])
    const active = await env.DB.prepare(
      `SELECT count(*) AS c FROM users WHERE role='admin' AND enabled=1 AND deleted_at IS NULL`,
    ).first<{ c: number }>()
    expect(active!.c).toBe(1)
  })
})

describe('F03: server-generated webhook URL and split permission', () => {
  it('the register action takes no URL input and carries its own permission', () => {
    const action = adminActionRegistry.get('notification_center_telegram_webhook_register')!
    expect(action.permission).toBe('notifications.webhook.register')
    expect(action.permission).not.toBe('notifications.channels.write')
    expect(action.risk).toBe('write')
    expect(Object.keys(action.inputSchema.properties ?? {})).toEqual([])
    // MCP callers can no longer pass a webhookUrl at all.
    expect(action.inputSchema.additionalProperties).toBe(false)
  })

  it('webhook URL is derived from the verified panel domain on a fixed HTTPS path', async () => {
    // Migration 0007 seeds a verified panel domain; clear it for the negative case.
    await clearPanelDomains()
    expect(await resolveTelegramWebhookUrl(env.DB)).toBeNull()

    await seedVerifiedPanelDomain('sub.warp.dpdns.org')
    expect(await resolveTelegramWebhookUrl(env.DB)).toBe('https://sub.warp.dpdns.org/api/telegram/webhook')

    // Even with site protocol http the webhook stays HTTPS.
    await seedVerifiedPanelDomain('panel.example.com', 'http')
    expect(await resolveTelegramWebhookUrl(env.DB)).toBe('https://panel.example.com/api/telegram/webhook')

    // An unverified domain must not produce a URL.
    await env.DB.prepare(`UPDATE domains SET verification_status='pending', verified_at=NULL WHERE id='dom_sec'`).run()
    expect(await resolveTelegramWebhookUrl(env.DB)).toBeNull()
  })

  it('web entry refuses registration without a verified panel domain and never sends an arbitrary URL', async () => {
    const adminCookie = await login()
    const endpoint = '/api/admin/notifications/telegram/webhook'
    setTelegramSecrets(true)
    await clearPanelDomains()

    // Secrets configured but no verified panel domain -> 409, no setWebhook input accepted.
    const noDomain = await fetchApi(endpoint, withCookie(adminCookie, jsonRequest({})))
    expect(noDomain.status).toBe(409)
    expect((await noDomain.json() as { error: { code: string } }).error.code).toBe('PANEL_DOMAIN_UNVERIFIED')

    // The web entry always submits an empty input; a smuggled webhookUrl is
    // ignored here and rejected by the strict MCP input schema (asserted
    // above via inputSchema: no properties, additionalProperties false).
    const smuggled = await fetchApi(endpoint, withCookie(adminCookie,
      jsonRequest({ webhookUrl: 'https://evil.example.com/hook' })))
    expect(smuggled.status).toBe(409)
    expect((await smuggled.json() as { error: { code: string } }).error.code).toBe('PANEL_DOMAIN_UNVERIFIED')

    await seedVerifiedPanelDomain('sub.warp.dpdns.org')
    const ok = await fetchApi(endpoint, withCookie(adminCookie, jsonRequest({})))
    expect(ok.status).toBe(200)
    const body = await ok.json() as { ok: boolean, webhookUrl: string, detail: string | null }
    // Telegram is unreachable from the test sandbox, so delivery reports
    // failure — but the registered destination is the fixed panel URL.
    expect(body.webhookUrl).toBe('https://sub.warp.dpdns.org/api/telegram/webhook')
    expect(body.detail).toContain('setWebhook failed')
  })
})
