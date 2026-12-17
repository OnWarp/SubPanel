import { applyD1Migrations, env, SELF } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  resolveMailConfig,
  sendEmailVerificationCode,
  sendMail,
  setEmailVerificationDeliverer,
  type EmailVerificationMessage,
} from '../../../worker/accounts/email'
import {
  findPendingVerification,
  issueVerificationCode,
  setVerificationCodeSecret,
  verifyVerificationCode,
} from '../../../worker/accounts/email-verification'
import { hashPassword } from '../../../worker/accounts/password'
import { readAccounts } from '../../../worker/accounts/repository'
import { writeAccountsSnapshot as writeAccounts } from '../../../worker/migration/accounts'
import type { AccountUser } from '../../../worker/accounts/schema'
import { setUserEmail } from '../../../worker/accounts/d1-repository'
import { ACCOUNTS_D1_READY_KEY, markModuleReady } from '../../../worker/db/module-switch'
import { putSetting } from '../../../worker/db/settings-repository'
import { hashToken } from '../../../worker/platform/crypto'
import { deliverMailJob, enqueueBroadcast } from '../../../worker/admin/mail-jobs'
import { applyMigrations, baseInitMigration, emailVerificationPurposeMigration, emptyDatabase, splitSqlStatements } from './d1'
import migration from '../../../migrations/0050_mcp_admin.sql?raw'
import planTasks from '../../../migrations/0052_plan_mcp_tasks.sql?raw'
import { tokenDigest } from '../../../worker/mcp/oauth'
import { jsonRequest, login, resetData, setupAdmin, TEST_ORIGIN, withCookie } from './helpers'

const NOW = '2026-01-01T00:00:00.000Z'
const captured: EmailVerificationMessage[] = []

beforeEach(async () => {
  captured.length = 0
  setEmailVerificationDeliverer(async (message) => {
    captured.push(message)
  })
  setVerificationCodeSecret(null)
  await resetData()
  await emptyDatabase(env.DB)
  await applyMigrations(env.DB)
  await markModuleReady(env.DB, ACCOUNTS_D1_READY_KEY)
})

afterEach(() => {
  vi.unstubAllGlobals()
  const mutable = env as unknown as Record<string, unknown>
  delete mutable.RESEND_API_KEY
  delete mutable.SMTP_URL
  delete mutable.MAIL_FROM
})

async function createAccountUser(
  username: string,
  password: string,
  email?: { address: string; verified: boolean },
): Promise<AccountUser> {
  const accounts = await readAccounts(env)
  const user: AccountUser = {
    id: `usr_${accounts.nextUserId}`,
    username,
    password: await hashPassword(password),
    role: 'user',
    enabled: true,
    sessionVersion: 1,
    createdAt: NOW,
    updatedAt: NOW,
  }
  await writeAccounts(
    env,
    { ...accounts, users: [...accounts.users, user], nextUserId: accounts.nextUserId + 1 },
    NOW,
  )
  if (!email) return user
  // The accounts snapshot upsert deliberately never writes the email
  // columns; binding goes through setUserEmail like the production flow.
  const bound = {
    email: email.address,
    emailNormalized: email.address,
    emailVerifiedAt: email.verified ? NOW : null,
  }
  await setUserEmail(env.DB, user.id, bound, NOW)
  return { ...user, ...bound }
}

const otherCode = (code: string): string => (code === '000000' ? '111111' : '000000')

describe('verification code service', () => {
  beforeEach(async () => {
    await setupAdmin()
  })

  it('issues a code and verifies it exactly once', async () => {
    const user = await createAccountUser('binder', 'binder-password-1')
    const { expiresAt } = await issueVerificationCode(env.DB, {
      email: 'Binder@Example.com',
      purpose: 'bind_email',
      userId: user.id,
    })
    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now())
    expect(captured).toHaveLength(1)
    expect(captured[0]).toMatchObject({ to: 'binder@example.com', purpose: 'bind_email', username: 'binder' })
    const code = captured[0].code
    expect(code).toMatch(/^\d{6}$/)

    await expect(
      verifyVerificationCode(env.DB, { email: 'binder@example.com', purpose: 'bind_email', code }),
    ).resolves.toBe(true)
    await expect(
      verifyVerificationCode(env.DB, { email: 'binder@example.com', purpose: 'bind_email', code }),
    ).resolves.toBe(false)
    const row = await env.DB.prepare('SELECT consumed_at FROM email_verifications').first<{ consumed_at: string }>()
    expect(row?.consumed_at).not.toBeNull()
  })

  it('rejects a wrong code but keeps the right one usable', async () => {
    await issueVerificationCode(env.DB, { email: 'a@example.com', purpose: 'register' })
    const code = captured[0].code
    await expect(
      verifyVerificationCode(env.DB, { email: 'a@example.com', purpose: 'register', code: otherCode(code) }),
    ).resolves.toBe(false)
    await expect(
      verifyVerificationCode(env.DB, { email: 'a@example.com', purpose: 'register', code }),
    ).resolves.toBe(true)
  })

  it('locks the code after five wrong attempts, even for the right code', async () => {
    await issueVerificationCode(env.DB, { email: 'b@example.com', purpose: 'reset_password' })
    const code = captured[0].code
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(
        verifyVerificationCode(env.DB, { email: 'b@example.com', purpose: 'reset_password', code: otherCode(code) }),
      ).resolves.toBe(false)
    }
    await expect(
      verifyVerificationCode(env.DB, { email: 'b@example.com', purpose: 'reset_password', code }),
    ).rejects.toMatchObject({ status: 429, code: 'TOO_MANY_ATTEMPTS' })
  })

  it('stops verifying once the code expires', async () => {
    await issueVerificationCode(env.DB, { email: 'c@example.com', purpose: 'register' })
    const code = captured[0].code
    await env.DB.prepare("UPDATE email_verifications SET expires_at = '2000-01-01T00:00:00.000Z'").run()
    await expect(
      verifyVerificationCode(env.DB, { email: 'c@example.com', purpose: 'register', code }),
    ).resolves.toBe(false)
    const pending = await findPendingVerification(env.DB, { email: 'c@example.com', purpose: 'register' })
    expect(pending?.expiresAt).toBe('2000-01-01T00:00:00.000Z')
  })

  it('enforces the resend cooldown while a code is live', async () => {
    await issueVerificationCode(env.DB, { email: 'd@example.com', purpose: 'register' })
    await expect(issueVerificationCode(env.DB, { email: 'd@example.com', purpose: 'register' })).rejects.toMatchObject(
      { status: 429, code: 'CODE_TOO_SOON' },
    )
    expect(captured).toHaveLength(1)
  })

  it('replaces the previous code when a new one is issued', async () => {
    await issueVerificationCode(env.DB, { email: 'e@example.com', purpose: 'change_email' })
    await env.DB.prepare("UPDATE email_verifications SET created_at = '2000-01-01T00:00:00.000Z'").run()
    await issueVerificationCode(env.DB, { email: 'e@example.com', purpose: 'change_email' })
    expect(captured).toHaveLength(2)
    const rows = await env.DB.prepare(
      'SELECT COUNT(*) AS count FROM email_verifications WHERE consumed_at IS NULL',
    ).first<{ count: number }>()
    expect(rows?.count).toBe(1)
    await expect(
      verifyVerificationCode(env.DB, { email: 'e@example.com', purpose: 'change_email', code: captured[1].code }),
    ).resolves.toBe(true)
  })

  it('scopes codes by purpose', async () => {
    await issueVerificationCode(env.DB, { email: 'f@example.com', purpose: 'register' })
    const code = captured[0].code
    await expect(
      verifyVerificationCode(env.DB, { email: 'f@example.com', purpose: 'reset_password', code }),
    ).resolves.toBe(false)
    await expect(
      verifyVerificationCode(env.DB, { email: 'f@example.com', purpose: 'register', code }),
    ).resolves.toBe(true)
  })

  it('stores HMAC hashes and allows register codes without a user', async () => {
    await issueVerificationCode(env.DB, { email: 'g@example.com', purpose: 'register' })
    const code = captured[0].code
    const row = await env.DB.prepare('SELECT user_id, token_hash FROM email_verifications').first<{
      user_id: string | null
      token_hash: string
    }>()
    expect(row?.user_id).toBeNull()
    expect(row?.token_hash).not.toBe(code)
    // The batch-4 plain SHA-256 storage must be gone.
    expect(row?.token_hash).not.toBe(await hashToken(code))
  })

  it('upgrades batch-4 rows through 0002, defaulting purpose to bind_email', async () => {
    await emptyDatabase(env.DB)
    await applyD1Migrations(env.DB, [baseInitMigration])
    await env.DB.prepare(
      `INSERT INTO users (
        id, username, role, enabled,
        password_algorithm, password_iterations, password_salt, password_hash,
        session_version, created_at, updated_at
      ) VALUES ('usr_1', 'legacy', 'user', 1, 'PBKDF2-SHA-256', 1000, 'salt-value-0123456789ab', 'hash-value', 0, ?, ?)`,
    ).bind(NOW, NOW).run()
    await env.DB.prepare(
      `INSERT INTO email_verifications (user_id, email, email_normalized, token_hash, expires_at, consumed_at, created_at)
       VALUES ('usr_1', 'legacy@example.com', 'legacy@example.com', 'legacy-hash', '2027-01-01T00:00:00.000Z', NULL, ?)`,
    ).bind(NOW).run()

    await applyD1Migrations(env.DB, [emailVerificationPurposeMigration])
    const row = await env.DB.prepare('SELECT purpose, token_hash FROM email_verifications').first<{
      purpose: string
      token_hash: string
    }>()
    expect(row).toEqual({ purpose: 'bind_email', token_hash: 'legacy-hash' })
  })
})

describe('mail configuration', () => {
  const message = { to: 'someone@example.com', subject: 'Hi', text: 'text', html: '<p>text</p>' }

  it('reports a missing configuration instead of pretending the code was sent', async () => {
    setEmailVerificationDeliverer(null)
    await expect(sendMail(message)).resolves.toEqual({ ok: false, provider: null, error: '邮件服务未配置' })
    await expect(
      sendEmailVerificationCode({ to: 'someone@example.com', code: '123456' }),
    ).resolves.toEqual({ ok: false, provider: null, error: '邮件服务未配置' })
    await expect(resolveMailConfig()).resolves.toBeNull()
  })

  it('prefers the SMTP_URL secret over settings', async () => {
    const mutable = env as unknown as Record<string, unknown>
    mutable.SMTP_URL = 'smtps://user:pass@smtp.example.com'
    mutable.MAIL_FROM = 'noreply@example.com'
    await putSetting(env.DB, 'mail_provider', 'resend', NOW)
    await expect(resolveMailConfig()).resolves.toEqual({
      provider: 'smtp',
      from: 'noreply@example.com',
      smtp: { host: 'smtp.example.com', port: 465, user: 'user', pass: 'pass', secure: true },
    })
  })

  it('falls back to system_settings for SMTP', async () => {
    await putSetting(env.DB, 'mail_provider', 'smtp', NOW)
    await putSetting(env.DB, 'mail_from', 'noreply@example.com', NOW)
    await putSetting(env.DB, 'mail_smtp_host', 'mail.example.com', NOW)
    await putSetting(env.DB, 'mail_smtp_port', '2525', NOW)
    await expect(resolveMailConfig()).resolves.toEqual({
      provider: 'smtp',
      from: 'noreply@example.com',
      smtp: { host: 'mail.example.com', port: 2525, user: undefined, pass: undefined, secure: false },
    })
  })

  it('resolves Resend from system_settings', async () => {
    await putSetting(env.DB, 'mail_provider', 'resend', NOW)
    await putSetting(env.DB, 'mail_from', 'noreply@example.com', NOW)
    await putSetting(env.DB, 'mail_resend_api_key', 're_test_key', NOW)
    await expect(resolveMailConfig()).resolves.toEqual({
      provider: 'resend',
      apiKey: 're_test_key',
      from: 'noreply@example.com',
    })
  })

  it('rejects an out-of-range SMTP port in settings', async () => {
    await putSetting(env.DB, 'mail_provider', 'smtp', NOW)
    await putSetting(env.DB, 'mail_from', 'noreply@example.com', NOW)
    await putSetting(env.DB, 'mail_smtp_host', 'mail.example.com', NOW)
    await putSetting(env.DB, 'mail_smtp_port', '70000', NOW)
    await expect(resolveMailConfig()).resolves.toBeNull()
  })

  it('sends through Resend when the secret is configured', async () => {
    const mutable = env as unknown as Record<string, unknown>
    mutable.RESEND_API_KEY = 're_secret'
    mutable.MAIL_FROM = 'noreply@example.com'
    const calls: { url: string; init: RequestInit }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init })
        return new Response('{}', { status: 200 })
      }),
    )
    await expect(sendMail(message)).resolves.toEqual({ ok: true, provider: 'resend' })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.resend.com/emails')
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe('Bearer re_secret')
    expect(JSON.parse(calls[0].init.body as string)).toMatchObject({
      from: 'noreply@example.com',
      to: 'someone@example.com',
      subject: 'Hi',
    })
  })
})

describe('password recovery endpoints', () => {
  beforeEach(async () => {
    await setupAdmin()
    await createAccountUser('member', 'old-password-1', { address: 'member@example.com', verified: true })
  })

  it('answers forgot identically for unknown mailboxes and sends nothing', async () => {
    const response = await SELF.fetch(
      `${TEST_ORIGIN}/api/password/forgot`,
      jsonRequest({ email: 'ghost@example.com' }),
    )
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ ok: true })
    expect(captured).toHaveLength(0)
  })

  it('resets the password with a code and invalidates the old session', async () => {
    const oldCookie = await login('member', 'old-password-1')

    const forgot = await SELF.fetch(
      `${TEST_ORIGIN}/api/password/forgot`,
      jsonRequest({ email: 'member@example.com' }),
    )
    expect(forgot.status).toBe(200)
    expect(captured).toHaveLength(1)
    expect(captured[0]).toMatchObject({ to: 'member@example.com', purpose: 'reset_password' })
    const code = captured[0].code

    const wrong = await SELF.fetch(
      `${TEST_ORIGIN}/api/password/reset`,
      jsonRequest({ email: 'member@example.com', code: otherCode(code), newPassword: 'new-password-2' }),
    )
    expect(wrong.status).toBe(401)

    const reset = await SELF.fetch(
      `${TEST_ORIGIN}/api/password/reset`,
      jsonRequest({ email: 'member@example.com', code, newPassword: 'new-password-2' }),
    )
    expect(reset.status).toBe(200)

    const stale = await SELF.fetch(`${TEST_ORIGIN}/api/account/me`, withCookie(oldCookie))
    expect(stale.status).toBe(401)

    const oldLogin = await SELF.fetch(
      `${TEST_ORIGIN}/api/login`,
      jsonRequest({ username: 'member', password: 'old-password-1' }),
    )
    expect(oldLogin.status).toBe(401)
    const newLogin = await SELF.fetch(
      `${TEST_ORIGIN}/api/login`,
      jsonRequest({ username: 'member', password: 'new-password-2' }),
    )
    expect(newLogin.status).toBe(200)
  })

  it('reports an expired reset code', async () => {
    await SELF.fetch(`${TEST_ORIGIN}/api/password/forgot`, jsonRequest({ email: 'member@example.com' }))
    const code = captured[0].code
    await env.DB.prepare("UPDATE email_verifications SET expires_at = '2000-01-01T00:00:00.000Z'").run()
    const reset = await SELF.fetch(
      `${TEST_ORIGIN}/api/password/reset`,
      jsonRequest({ email: 'member@example.com', code, newPassword: 'new-password-2' }),
    )
    expect(reset.status).toBe(410)
  })

  it('stays inert before the accounts D1 switch', async () => {
    await env.DB.prepare('DELETE FROM system_settings WHERE key = ?').bind(ACCOUNTS_D1_READY_KEY).run()
    const forgot = await SELF.fetch(
      `${TEST_ORIGIN}/api/password/forgot`,
      jsonRequest({ email: 'member@example.com' }),
    )
    expect(forgot.status).toBe(200)
    expect(captured).toHaveLength(0)
    const reset = await SELF.fetch(
      `${TEST_ORIGIN}/api/password/reset`,
      jsonRequest({ email: 'member@example.com', code: '123456', newPassword: 'new-password-2' }),
    )
    expect(reset.status).toBe(409)
  })
})

describe('admin mail test endpoint', () => {
  beforeEach(async () => {
    await setupAdmin()
  })

  it('requires an authenticated admin', async () => {
    const anonymous = await SELF.fetch(
      `${TEST_ORIGIN}/api/admin/mail/test`,
      jsonRequest({ email: 'someone@example.com' }),
    )
    expect(anonymous.status).toBe(401)

    await createAccountUser('plain', 'plain-password-1')
    const userCookie = await login('plain', 'plain-password-1')
    const forbidden = await SELF.fetch(
      `${TEST_ORIGIN}/api/admin/mail/test`,
      jsonRequest({ email: 'someone@example.com' }, withCookie(userCookie)),
    )
    expect(forbidden.status).toBe(403)
  })

  it('reports the unconfigured state as data', async () => {
    const adminCookie = await login()
    const response = await SELF.fetch(
      `${TEST_ORIGIN}/api/admin/mail/test`,
      jsonRequest({ email: 'someone@example.com' }, withCookie(adminCookie)),
    )
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ ok: false, provider: null, error: '邮件服务未配置' })
  })
})

it('uses one provider attempt and the delivery id when the reply is lost', async () => {
  const mutable = env as unknown as Record<string, unknown>
  mutable.RESEND_API_KEY = 're_fixture_only'
  mutable.MAIL_FROM = 'noreply@example.com'
  const transport = vi.fn(async (_url: string, request: RequestInit) => {
    expect(new Headers(request.headers).get('Idempotency-Key')).toBe('registered-delivery-1')
    throw new Error('fixture connection closed after request')
  })
  vi.stubGlobal('fetch', transport)
  const result = await sendMail({
    to: 'recipient@example.com', subject: 'Test', text: 'Test', html: '<p>Test</p>',
  }, 'registered-delivery-1')
  expect(result).toMatchObject({ ok: false, provider: 'resend' })
  expect(transport).toHaveBeenCalledTimes(1)
})

it('records uncertain broadcast delivery and never submits that item again', async () => {
  await setupAdmin()
  await env.DB.prepare("UPDATE users SET email='broadcast@example.com' WHERE id='usr_1'").run()
  const mutable = env as unknown as Record<string, unknown>
  mutable.RESEND_API_KEY = 're_fixture_only'
  mutable.MAIL_FROM = 'noreply@example.com'
  const transport = vi.fn(async (_url: string, _request: RequestInit) => {
    throw new Error('fixture upstream closed after submission')
  })
  vi.stubGlobal('fetch', transport)
  const id = await enqueueBroadcast({
    env, principal: { id: 'usr_1', username: 'admin', role: 'admin', sessionVersion: 0 },
    requestId: 'broadcast-fixture', grantId: '', grantRevision: 0, userScope: 'all',
  }, { subject: 'Test', body: 'Test', target: 'all' })

  expect(transport).not.toHaveBeenCalled()
  expect(await deliverMailJob(env.DB, id)).toMatchObject({ status: 'failed', failed: 1 })
  expect(await env.DB.prepare('SELECT status FROM admin_mail_items WHERE job_id=?').bind(id).first('status'))
    .toBe('needs_review')
  expect(await deliverMailJob(env.DB, id)).toMatchObject({ status: 'failed', failed: 1 })
  expect(transport).toHaveBeenCalledTimes(1)
  expect(new Headers(transport.mock.calls[0][1].headers).get('Idempotency-Key')).toBe('broadcast-' + id + '-usr_1')
})

it('sends a test email through both entries with one source-specific audit and a masked tool result', async () => {
  await setupAdmin()
  const cookie = await login()
  const { DB: db } = env
  await db.batch(splitSqlStatements(migration).map(sql => db.prepare(sql)))
  const token = 'a'.repeat(64)
  const now = Date.now()
  await db.prepare("INSERT INTO system_settings(key,value,updated_at) VALUES ('mcp_enabled','true',?)")
    .bind(new Date(now).toISOString()).run()
  await db.prepare(`INSERT INTO mcp_grants(id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
    SELECT 'mail-test-grant', id, session_version, 'subpanel-sdk-local', ?, '["mail.test.send"]', '{"users":"all"}', ?, ?
    FROM users WHERE role='admin'`).bind('http://127.0.0.1:49158/mcp', now + 300_000, now).run()
  await db.prepare("INSERT INTO mcp_tokens(digest,grant_id,kind,expires_at) VALUES (?,'mail-test-grant','access',?)")
    .bind(await tokenDigest(token), now + 300_000).run()

  const mutable = env as unknown as Record<string, unknown>
  mutable.RESEND_API_KEY = 're_fixture_only'
  mutable.MAIL_FROM = 'noreply@example.com'
  const transport = vi.fn(async (_url: string, request: RequestInit) => {
    expect(new Headers(request.headers).get('Idempotency-Key')).toEqual(expect.any(String))
    return new Response(JSON.stringify({ id: 'resend-fixture' }), { status: 200 })
  })
  vi.stubGlobal('fetch', transport)

  const email = 'test-recipient@example.com'
  const web = await SELF.fetch(`${TEST_ORIGIN}/api/admin/mail/test`, jsonRequest({ email }, withCookie(cookie)))
  expect(web.status).toBe(200)
  expect(await web.json()).toEqual({ ok: true, provider: 'resend' })

  const call = (args: Record<string, unknown>) => SELF.fetch('http://127.0.0.1:49158/mcp', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mail_test_create', arguments: args } }),
  })
  const args = { email, key: crypto.randomUUID() }
  const first = await call(args)
  expect(first.status).toBe(200)
  const result = (await first.json<{ result: { structuredContent?: { id: string; status: string; ok: boolean; provider: string | null } } }>()).result
  expect(result.structuredContent).toMatchObject({ status: 'sent', ok: true, provider: 'resend' })
  const replay = (await (await call(args)).json<{ result: { structuredContent?: { id: string } } }>()).result
  expect(replay.structuredContent?.id).toBe(result.structuredContent?.id)
  expect(transport).toHaveBeenCalledTimes(2)

  const audit = await db.prepare(`SELECT json_extract(detail,'$.source') AS source FROM audit_logs
    WHERE action='mail_test_create' ORDER BY source`).all()
  expect(audit.results).toEqual([{ source: 'mcp' }, { source: 'web' }])
  expect(JSON.stringify(result)).not.toContain(email)
})

it('sends a broadcast through both entries with one source-specific audit each', async () => {
  await setupAdmin()
  const cookie = await login()
  const { DB: db } = env
  await db.batch([migration, planTasks].flatMap(splitSqlStatements).map(sql => db.prepare(sql)))
  const token = 'b'.repeat(64)
  const now = Date.now()
  await db.prepare("INSERT INTO system_settings(key,value,updated_at) VALUES ('mcp_enabled','true',?)")
    .bind(new Date(now).toISOString()).run()
  await db.prepare(`INSERT INTO mcp_grants(id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
    SELECT 'mail-broadcast-grant', id, session_version, 'subpanel-sdk-local', ?, '["mail.broadcasts.send"]', '{"users":"all"}', ?, ?
    FROM users WHERE role='admin'`).bind('http://127.0.0.1:49158/mcp', now + 300_000, now).run()
  await db.prepare("INSERT INTO mcp_tokens(digest,grant_id,kind,expires_at) VALUES (?,'mail-broadcast-grant','access',?)")
    .bind(await tokenDigest(token), now + 300_000).run()
  await db.prepare("UPDATE users SET email='broadcast-recipient@example.com' WHERE id='usr_1'").run()

  const mutable = env as unknown as Record<string, unknown>
  mutable.RESEND_API_KEY = 're_fixture_only'
  mutable.MAIL_FROM = 'noreply@example.com'
  const transport = vi.fn(async () => new Response(JSON.stringify({ id: 'resend-fixture' }), { status: 200 }))
  vi.stubGlobal('fetch', transport)

  const web = await SELF.fetch(`${TEST_ORIGIN}/api/admin/mail-broadcasts`,
    jsonRequest({ subject: '网页群发', body: '网页正文', target: 'all' }, withCookie(cookie)))
  expect(web.status).toBe(201)
  expect(await web.json()).toMatchObject({ status: 'sent', total: 1, sent: 1, failed: 0 })

  const call = (args: Record<string, unknown>) => SELF.fetch('http://127.0.0.1:49158/mcp', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mail_broadcasts_create', arguments: args } }),
  })
  const send = { subject: '委托群发', body: '委托正文', target: 'all' }
  const offered = (await (await call(send)).json<{ result: { structuredContent?: { approvalId: string; count: number }; content?: { text: string }[] } }>()).result
  expect(offered.structuredContent, JSON.stringify(offered.content)).toMatchObject({ count: 1 })
  const approvalId = String(offered.structuredContent?.approvalId)
  expect((await SELF.fetch(`${TEST_ORIGIN}/api/admin/system/agent/approvals/${approvalId}`,
    withCookie(cookie))).status).toBe(200)
  const approved = await SELF.fetch(`${TEST_ORIGIN}/api/admin/system/agent/approvals/${approvalId}`,
    jsonRequest({}, { method: 'POST', headers: withCookie(cookie).headers }))
  expect(approved.status).toBe(200)
  const queued = (await (await call({ ...send, approvalId })).json<{ result: { structuredContent?: { status: string; total: number } } }>()).result
  expect(queued.structuredContent).toMatchObject({ status: 'sending', total: 1 })

  const audit = await db.prepare(`SELECT json_extract(detail,'$.source') AS source FROM audit_logs
    WHERE action='mail_broadcasts_create' ORDER BY source`).all()
  expect(audit.results).toEqual([{ source: 'mcp' }, { source: 'web' }])
})


describe('F06 atomic reset and F10 concurrent quota regressions', () => {
  beforeEach(async () => {
    await setupAdmin()
    await createAccountUser('member2', 'old-password-1', { address: 'member2@example.com', verified: true })
  })

  it('lets only one of two concurrent resets with the same code succeed', async () => {
    const forgot = await SELF.fetch(`${TEST_ORIGIN}/api/password/forgot`, jsonRequest({ email: 'member2@example.com' }))
    expect(forgot.status).toBe(200)
    expect(captured).toHaveLength(1)
    const code = captured[0].code
    const attempt = () => SELF.fetch(`${TEST_ORIGIN}/api/password/reset`,
      jsonRequest({ email: 'member2@example.com', code, newPassword: 'new-password-2' }))
    const [first, second] = await Promise.all([attempt(), attempt()])
    expect([first.status, second.status].sort()).toEqual([200, 401])
    const row = await env.DB.prepare(
      "SELECT consumed_at FROM email_verifications WHERE purpose = 'reset_password'",
    ).first<{ consumed_at: string | null }>()
    expect(row?.consumed_at).not.toBeNull()
    const oldLogin = await SELF.fetch(`${TEST_ORIGIN}/api/login`, jsonRequest({ username: 'member2', password: 'old-password-1' }))
    expect(oldLogin.status).toBe(401)
    const newLogin = await SELF.fetch(`${TEST_ORIGIN}/api/login`, jsonRequest({ username: 'member2', password: 'new-password-2' }))
    expect(newLogin.status).toBe(200)
  })

  it('counts concurrent wrong-code attempts atomically and locks at five', async () => {
    await issueVerificationCode(env.DB, { email: 'lock@example.com', purpose: 'reset_password' })
    const code = captured[captured.length - 1].code
    const wrong = otherCode(code)
    const results = await Promise.allSettled(Array.from({ length: 6 }, () =>
      verifyVerificationCode(env.DB, { email: 'lock@example.com', purpose: 'reset_password', code: wrong })))
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    const fulfilled = results.filter((r): r is PromiseFulfilledResult<boolean> => r.status === 'fulfilled')
    expect(fulfilled).toHaveLength(5)
    expect(fulfilled.every(r => r.value === false)).toBe(true)
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reason).toMatchObject({ status: 429, code: 'TOO_MANY_ATTEMPTS' })
  })

  it('reserves the login quota atomically under concurrent wrong passwords', async () => {
    const attempts = await Promise.all(Array.from({ length: 12 }, () =>
      SELF.fetch(`${TEST_ORIGIN}/api/login`, jsonRequest({ username: 'member2', password: 'wrong-password' }))))
    const statuses = attempts.map((response) => response.status)
    expect(statuses.filter((status) => status === 401)).toHaveLength(10)
    expect(statuses.filter((status) => status === 429)).toHaveLength(2)
    // The correct password is still refused while the failure window is full.
    const correct = await SELF.fetch(`${TEST_ORIGIN}/api/login`, jsonRequest({ username: 'member2', password: 'old-password-1' }))
    expect(correct.status).toBe(429)
  })
})
