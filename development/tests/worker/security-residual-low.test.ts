import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyMigrations } from './d1'
import {
  ADMIN_PASSWORD,
  jsonRequest,
  login,
  resetData,
  setupAdmin,
  TEST_ORIGIN,
  withCookie,
} from './helpers'
import { cleanRetentionRecords, EMAIL_VERIFICATION_RETENTION_MS } from '../../../worker/operations/retention.js'
import { runCron } from '../../../worker/operations/cron.js'
import { resolveTelegramWebhookUrl, TELEGRAM_WEBHOOK_PATH } from '../../../worker/notifications/core/telegram-provider.js'
import { sessionRevoked, verifySessionToken } from '../../../worker/accounts/session.js'
import { getOrCreateCryptoMaterial, signHmac, toBase64Url } from '../../../worker/platform/crypto.js'

const fetchApi = (path: string, init: RequestInit = {}) => exports.default.fetch(`${TEST_ORIGIN}${path}`, init)

const BOT_TOKEN = '123456789:AAE_test_bot_token'
const WEBHOOK_SECRET = 'test-webhook-secret-0123456789'
const telegramCalls: Array<{ method: string; body: Record<string, unknown> }> = []
const setTelegramSecrets = (withSecrets: boolean) => {
  const mutable = env as unknown as Record<string, unknown>
  if (withSecrets) {
    mutable.TELEGRAM_BOT_TOKEN = BOT_TOKEN
    mutable.TELEGRAM_WEBHOOK_SECRET = WEBHOOK_SECRET
  } else {
    delete mutable.TELEGRAM_BOT_TOKEN
    delete mutable.TELEGRAM_WEBHOOK_SECRET
  }
}

beforeEach(async () => {
  await applyMigrations()
  await resetData()
  await setupAdmin()
  telegramCalls.length = 0
})

afterEach(() => {
  vi.unstubAllGlobals()
  setTelegramSecrets(false)
})

describe('N08: retention for verification codes, rate limits and revocations', () => {
  it('migration 0070 adds expires_at to revoked_sessions plus retention indexes', async () => {
    const columns = await env.DB.prepare(`PRAGMA table_info(revoked_sessions)`).all<{ name: string }>()
    expect(columns.results.map(column => column.name)).toContain('expires_at')
    const indexes = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_revoked_sessions_expires', 'email_verifications_expires_at')`,
    ).all<{ name: string }>()
    expect(indexes.results.map(index => index.name).sort()).toEqual([
      'email_verifications_expires_at',
      'idx_revoked_sessions_expires',
    ])
  })

  it('sweeps expired rows in all three tables and keeps fresh ones', async () => {
    const now = Date.now()
    const oldIso = new Date(now - EMAIL_VERIFICATION_RETENTION_MS - 60_000).toISOString()
    const freshIso = new Date(now + 10 * 60_000).toISOString()
    const oldSeconds = Math.floor(now / 1_000) - 3600
    const freshSeconds = Math.floor(now / 1_000) + 3600
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO email_verifications (user_id, email, email_normalized, purpose, token_hash, expires_at, consumed_at, created_at)
        VALUES (NULL, 'old@example.com', 'old@example.com', 'register', 'hash-old', ?, NULL, ?)`).bind(oldIso, oldIso),
      env.DB.prepare(`INSERT INTO email_verifications (user_id, email, email_normalized, purpose, token_hash, expires_at, consumed_at, created_at)
        VALUES (NULL, 'fresh@example.com', 'fresh@example.com', 'register', 'hash-fresh', ?, NULL, ?)`).bind(freshIso, freshIso),
      // Buckets the old cron whitelist missed must be swept too.
      env.DB.prepare(`INSERT INTO rate_limits (bucket, subject, window_start, count, expires_at) VALUES ('email_code_attempt', '1', 100, 5, ?)`).bind(oldSeconds),
      env.DB.prepare(`INSERT INTO rate_limits (bucket, subject, window_start, count, expires_at) VALUES ('register_send_source', '10.0.0.1', 100, 1, ?)`).bind(oldSeconds),
      env.DB.prepare(`INSERT INTO rate_limits (bucket, subject, window_start, count, expires_at) VALUES ('login_source', '10.0.0.2', 100, 1, ?)`).bind(freshSeconds),
      env.DB.prepare(`INSERT INTO revoked_sessions (session_id, user_id, revoked_at, expires_at) VALUES ('sid-old', 'usr_1', ?, ?)`).bind(oldIso, oldIso),
      env.DB.prepare(`INSERT INTO revoked_sessions (session_id, user_id, revoked_at, expires_at) VALUES ('sid-fresh', 'usr_1', ?, ?)`).bind(freshIso, freshIso),
    ])

    await cleanRetentionRecords(env.DB, now)

    expect((await env.DB.prepare(`SELECT email_normalized AS e FROM email_verifications`).all<{ e: string }>()).results).toEqual([{ e: 'fresh@example.com' }])
    expect((await env.DB.prepare(`SELECT bucket, subject FROM rate_limits`).all<{ bucket: string; subject: string }>()).results).toEqual([{ bucket: 'login_source', subject: '10.0.0.2' }])
    expect((await env.DB.prepare(`SELECT session_id FROM revoked_sessions`).all<{ session_id: string }>()).results).toEqual([{ session_id: 'sid-fresh' }])
  })

  it('deletes in bounded batches past the 1000-row statement limit', async () => {
    const now = Date.now()
    const oldSeconds = Math.floor(now / 1_000) - 7200
    await env.DB.prepare(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 1100)
      INSERT INTO rate_limits (bucket, subject, window_start, count, expires_at)
      SELECT 'batch_sweep_test', 'subject-' || n, n, 1, ? FROM seq`).bind(oldSeconds).run()
    await cleanRetentionRecords(env.DB, now)
    const remaining = await env.DB.prepare(`SELECT COUNT(*) AS total FROM rate_limits WHERE bucket = 'batch_sweep_test'`).first<{ total: number }>()
    expect(remaining?.total).toBe(0)
  })

  it('runs the sweep from the existing scheduled cron path without a new trigger', async () => {
    const nowIso = new Date().toISOString()
    const oldSeconds = Math.floor(Date.parse(nowIso) / 1_000) - 3600
    await env.DB.prepare(`INSERT INTO rate_limits (bucket, subject, window_start, count, expires_at)
      VALUES ('email_code_attempt', '9', 50, 5, ?)`).bind(oldSeconds).run()
    const status = await runCron({ DATA: env.DATA, DB: env.DB }, { now: nowIso })
    expect(status.status).toBe('idle')
    const remaining = await env.DB.prepare(`SELECT COUNT(*) AS total FROM rate_limits WHERE bucket = 'email_code_attempt'`).first<{ total: number }>()
    expect(remaining?.total).toBe(0)
  })
})

describe('N09: Telegram webhook requires a currently verified, fresh panel domain', () => {
  const seedPanelDomain = async (status: string, verifiedAt: string) => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM domain_bindings'),
      env.DB.prepare('DELETE FROM domains'),
      env.DB.prepare(`INSERT INTO domains (id, hostname, verification_status, verified_at, last_checked_at, created_at, updated_at)
        VALUES ('dom_n09', 'subpanel.test', ?, ?, ?, ?, ?)`).bind(status, verifiedAt, verifiedAt, verifiedAt, verifiedAt),
      env.DB.prepare(`INSERT INTO domain_bindings (id, domain_id, purpose, enabled, is_primary, created_at, updated_at)
        VALUES ('dom_panel_n09', 'dom_n09', 'panel', 1, 1, ?, ?)`).bind(verifiedAt, verifiedAt),
    ])
  }

  it('resolves the webhook URL only for a freshly verified domain', async () => {
    const fresh = new Date().toISOString()
    await seedPanelDomain('verified', fresh)
    expect(await resolveTelegramWebhookUrl(env.DB)).toBe(`https://subpanel.test${TELEGRAM_WEBHOOK_PATH}`)

    // A failed re-check keeps verified_at but flips the status: no webhook URL.
    await seedPanelDomain('failed', fresh)
    expect(await resolveTelegramWebhookUrl(env.DB)).toBeNull()

    // A stale verification (older than the freshness window) does not qualify.
    const stale = new Date(Date.now() - 31 * 24 * 60 * 60 * 1_000).toISOString()
    await seedPanelDomain('verified', stale)
    expect(await resolveTelegramWebhookUrl(env.DB)).toBeNull()
  })

  it('blocks webhook re-registration after a failed re-check, without rotating the secret', async () => {
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      const parsed = new URL(String(url))
      if (parsed.hostname === 'api.telegram.org') {
        telegramCalls.push({ method: parsed.pathname.split('/').pop()!, body: JSON.parse(String(init?.body)) as Record<string, unknown> })
        return Response.json({ ok: true, result: true })
      }
      throw new Error(`Unexpected outbound request: ${String(url)}`)
    })
    setTelegramSecrets(true)
    const adminCookie = await login()
    const register = () => fetchApi('/api/admin/notifications/telegram/webhook', withCookie(adminCookie, jsonRequest({})))

    const fresh = new Date().toISOString()
    await seedPanelDomain('verified', fresh)
    const ok = await register()
    expect(ok.status).toBe(200)
    const setWebhook = telegramCalls.find(call => call.method === 'setWebhook')!
    expect(String(setWebhook.body.url)).toBe(`https://subpanel.test${TELEGRAM_WEBHOOK_PATH}`)
    expect(setWebhook.body.secret_token).toBe(WEBHOOK_SECRET)

    // Re-verification failed (status flips to 'failed', verified_at unchanged):
    // re-registration is refused and no new setWebhook call goes out.
    await seedPanelDomain('failed', fresh)
    const blocked = await register()
    expect(blocked.status).toBe(409)
    expect((await blocked.json() as { error: { code: string } }).error.code).toBe('PANEL_DOMAIN_UNVERIFIED')
    expect(telegramCalls.filter(call => call.method === 'setWebhook')).toHaveLength(1)
  })
})

describe('F13: session retirement, explicit logout failure and fail-closed revocation', () => {
  const sessionPayloadOf = async (cookie: string) => {
    const material = await getOrCreateCryptoMaterial(env.DATA)
    const token = cookie.slice(cookie.indexOf('=') + 1)
    return verifySessionToken(token, material.sessionKey)
  }

  it('logout records the revocation with the session expiry and kills the cookie', async () => {
    const cookie = await login()
    const payload = await sessionPayloadOf(cookie)
    expect(payload?.sid).toBeTruthy()

    const logout = await fetchApi('/api/account/logout', withCookie(cookie, jsonRequest({})))
    expect(logout.status).toBe(200)

    const revoked = await env.DB.prepare('SELECT session_id, user_id, expires_at FROM revoked_sessions WHERE session_id = ?')
      .bind(payload!.sid)
      .first<{
        session_id: string; user_id: string; expires_at: string
      }>()
    expect(revoked?.session_id).toBe(payload!.sid)
    expect(revoked?.user_id).toBe('usr_1')
    expect(revoked?.expires_at).toBe(new Date(payload!.expiresAt * 1_000).toISOString())

    expect((await fetchApi('/api/account', withCookie(cookie))).status).toBe(401)
  })

  it('reports an explicit error when the logout revocation write fails', async () => {
    const cookie = await login()
    // Block only the INSERT (the revocation SELECT keeps working, so the
    // request still authenticates and reaches the logout handler).
    await env.DB.prepare(`CREATE TRIGGER block_revocation_insert BEFORE INSERT ON revoked_sessions
      BEGIN SELECT RAISE(ABORT, 'blocked'); END`).run()
    try {
      const logout = await fetchApi('/api/account/logout', withCookie(cookie, jsonRequest({})))
      expect(logout.status).toBe(500)
      expect((await logout.json() as { error: { code: string } }).error.code).toBe('SESSION_REVOKE_FAILED')
    } finally {
      await env.DB.prepare('DROP TRIGGER block_revocation_insert').run()
    }
  })

  it('fails closed when the revocation lookup errors', async () => {
    const cookie = await login()
    await env.DB.prepare('ALTER TABLE revoked_sessions RENAME TO revoked_sessions_bak').run()
    try {
      // Any lookup error (D1 jitter, missing table) is treated as revoked.
      expect(await sessionRevoked(env.DB, 'any-sid')).toBe(true)
      expect((await fetchApi('/api/account', withCookie(cookie))).status).toBe(401)
    } finally {
      await env.DB.prepare('ALTER TABLE revoked_sessions_bak RENAME TO revoked_sessions').run()
    }
    // With the table back, an unknown sid is not revoked and the session works.
    expect(await sessionRevoked(env.DB, 'unknown-sid')).toBe(false)
    expect((await fetchApi('/api/account', withCookie(cookie))).status).toBe(200)
  })

  it('rejects legacy cookies without a session id', async () => {
    const material = await getOrCreateCryptoMaterial(env.DATA)
    const nowSeconds = Math.floor(Date.now() / 1_000)
    const payload = {
      version: 1,
      subject: 'usr_1',
      role: 'admin',
      sessionVersion: 0,
      issuedAt: nowSeconds,
      expiresAt: nowSeconds + 3600,
    }
    const encoded = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)))
    const legacyCookie = `subpanel_session=${encoded}.${await signHmac(encoded, material.sessionKey)}`
    expect((await fetchApi('/api/account', withCookie(legacyCookie))).status).toBe(401)
  })
})
