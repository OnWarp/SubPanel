import adminSessionDetailsSql from '../../../migrations/0087_admin_session_details.sql?raw'
import { registerUser } from '../../../worker/accounts/registration'
import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import registrationSql from '../../../migrations/0005_registration.sql?raw'
import auditSql from '../../../migrations/0010_stage3_admin.sql?raw'
import entitlementsSql from '../../../migrations/0008_entitlements.sql?raw'
import mcpMigration from '../../../migrations/0050_mcp_admin.sql?raw'
import tasksMigration from '../../../migrations/0052_plan_mcp_tasks.sql?raw'
import navMigration from '../../../migrations/0048_user_mobile_navigation.sql?raw'
import shortcutsMigration from '../../../migrations/0049_home_shortcuts.sql?raw'
import sessionRevocationsSql from '../../../migrations/0068_session_revocations.sql?raw'
import adminSessionsSql from '../../../migrations/0086_admin_sessions.sql?raw'
import retentionIndexesSql from '../../../migrations/0070_retention_indexes.sql?raw'
import { tokenDigest } from '../../../worker/mcp/oauth'
import { hashToken } from '../../../worker/platform/crypto'
import { clearAccountsStorage } from '../../../worker/accounts/d1-repository'
import { setEmailVerificationDeliverer } from '../../../worker/accounts/email'
import { ACCOUNTS_D1_READY_KEY, deleteSettings, markModuleReady } from '../../../worker/db/module-switch'
import { putRegistrationMode, REGISTRATION_MODE_KEY } from '../../../worker/db/settings-repository'
import { domainBindingsMigration, domainsMigration, emailVerificationPurposeMigration, initMigration, platformRendererMigration, siteDomainsP1Migration, softDeleteMigration, splitSqlStatements, userProfilesMigration } from './d1'
import { jsonRequest, login, resetData, setupAdmin, TEST_ORIGIN, withCookie } from './helpers'

const fetchApi = (path: string, init: RequestInit = {}) => exports.default.fetch(`${TEST_ORIGIN}${path}`, init)

const registrationMigration = {
  name: '0005_registration.sql',
  queries: splitSqlStatements(registrationSql),
}

let sentCodes: Array<{ to: string; code: string }> = []

beforeEach(async () => {
  await resetData()
  await applyD1Migrations(env.DB, [
    initMigration, emailVerificationPurposeMigration, softDeleteMigration, registrationMigration,
    domainsMigration,
    { name: '0008_entitlements.sql', queries: splitSqlStatements(entitlementsSql) },
    { name: '0010_stage3_admin.sql', queries: splitSqlStatements(auditSql) },
    domainBindingsMigration, siteDomainsP1Migration, platformRendererMigration, userProfilesMigration,
    // Session auth fails closed when the revocation table is missing (F13),
    // so this partial schema must include 0068 + 0070 like the real one.
    { name: '0068_session_revocations.sql', queries: splitSqlStatements(sessionRevocationsSql) },
    { name: '0070_retention_indexes.sql', queries: splitSqlStatements(retentionIndexesSql) },
    { name: '0086_admin_sessions.sql', queries: splitSqlStatements(adminSessionsSql) },
    { name: '0087_admin_session_details.sql', queries: splitSqlStatements(adminSessionDetailsSql) },
  ])
  // Redemptions reference users and invite codes, so they go first.
  await env.DB.prepare('DELETE FROM invite_code_redemptions').run()
  await clearAccountsStorage(env.DB)
  await env.DB.prepare('DELETE FROM invite_codes').run()
  await env.DB.prepare('DELETE FROM allowed_email_domains').run()
  await deleteSettings(env.DB, [REGISTRATION_MODE_KEY])
  await markModuleReady(env.DB, ACCOUNTS_D1_READY_KEY, '1970-01-01T00:00:00.000Z')
  sentCodes = []
  setEmailVerificationDeliverer(async (message) => {
    sentCodes.push({ to: message.to, code: message.code })
  })
})

afterEach(() => {
  setEmailVerificationDeliverer(null)
})

const codeFor = (email: string): string => {
  const sent = sentCodes.filter((entry) => entry.to === email)
  if (sent.length === 0) throw new Error(`No code was sent to ${email}`)
  return sent[sent.length - 1].code
}

const sendCode = (email: string) => fetchApi('/api/register/send-code', jsonRequest({ email }))

const register = (body: Record<string, unknown>) => fetchApi('/api/register', jsonRequest(body))

// N05: an invite code only proves registration qualification — the email OTP
// is still required, so invite-mode registrations send a code first.
const invitedRegister = async (username: string, email: string, inviteCode: string) => {
  const sent = await sendCode(email)
  expect(sent.status).toBe(200)
  return register({ username, password: PASSWORD, email, inviteCode, code: codeFor(email) })
}

const adminInvitations = (cookie: string, body: Record<string, unknown>) =>
  fetchApi('/api/admin/invitations', withCookie(cookie, jsonRequest(body)))

const countRows = async (table: string): Promise<number> => {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS count FROM ${table}`).first<{ count: number }>()
  return Number(row?.count ?? 0)
}

const PASSWORD = 'register-pass-123'

describe('registration modes', () => {
  it('defaults to closed and rejects send-code and register', async () => {
    const config = await fetchApi('/api/register/config')
    expect(config.status).toBe(200)
    expect(await config.json()).toEqual({ mode: 'closed' })

    const sent = await sendCode('new@example.com')
    expect(sent.status).toBe(403)
    expect((await sent.json() as { error: { code: string } }).error.code).toBe('REGISTRATION_CLOSED')

    const attempted = await register({
      username: 'newuser',
      password: PASSWORD,
      email: 'new@example.com',
      code: '123456',
    })
    expect(attempted.status).toBe(403)
  })

  it('registers in open mode and the new account can log in by username and by email', async () => {
    await setupAdmin()
    await putRegistrationMode(env.DB, 'open')
    expect((await sendCode('person@example.com')).status).toBe(200)

    const wrong = await register({
      username: 'person',
      password: PASSWORD,
      email: 'person@example.com',
      code: '000000',
    })
    expect(wrong.status).toBe(401)

    const created = await register({
      username: 'person',
      password: PASSWORD,
      email: 'person@example.com',
      code: codeFor('person@example.com'),
    })
    expect(created.status).toBe(201)
    const body = await created.json() as { user: { username: string; role: string; email: string } }
    expect(body.user.username).toBe('person')
    expect(body.user.role).toBe('user')
    expect(body.user.email).toBe('person@example.com')
    expect(created.headers.get('set-cookie')).toContain('subpanel_session=')

    const byUsername = await fetchApi('/api/login', jsonRequest({ username: 'person', password: PASSWORD }))
    expect(byUsername.status).toBe(200)
    const byEmail = await fetchApi('/api/login', jsonRequest({ identifier: 'Person@Example.com', password: PASSWORD }))
    expect(byEmail.status).toBe(200)
  })

  it('rejects duplicate username and duplicate email with one non-distinguishing conflict (F12)', async () => {
    await setupAdmin()
    await putRegistrationMode(env.DB, 'open')
    await sendCode('first@example.com')
    const first = await register({
      username: 'taken',
      password: PASSWORD,
      email: 'first@example.com',
      code: codeFor('first@example.com'),
    })
    expect(first.status).toBe(201)

    await sendCode('second@example.com')
    const dupeUsername = await register({
      username: 'taken',
      password: PASSWORD,
      email: 'second@example.com',
      code: codeFor('second@example.com'),
    })
    expect(dupeUsername.status).toBe(409)
    expect((await dupeUsername.json() as { error: { code: string } }).error.code).toBe('REGISTRATION_CONFLICT')

    // F12 regression: a taken email is indistinguishable from a taken
    // username, and no conflict is revealed before the proof is verified —
    // a bad code for a taken email still gets the code error, not a conflict.
    await sendCode('third@example.com')
    const dupeEmail = await register({
      username: 'another',
      password: PASSWORD,
      email: 'first@example.com',
      code: codeFor('third@example.com'),
    })
    expect(dupeEmail.status).toBe(400)
    expect((await dupeEmail.json() as { error: { code: string } }).error.code).toBe('NO_PENDING_CODE')

    const takenUsernameBadCode = await register({
      username: 'taken',
      password: PASSWORD,
      email: 'third@example.com',
      code: '000000',
    })
    expect(takenUsernameBadCode.status).toBe(401)
    expect((await takenUsernameBadCode.json() as { error: { code: string } }).error.code).toBe('INVALID_CODE')
  })

  it('returns the same conflict for a taken username and a taken email in invite mode (F12)', async () => {
    await setupAdmin()
    const adminCookie = await login()
    await putRegistrationMode(env.DB, 'invite')
    const invitations = await adminInvitations(adminCookie, { type: 'multi', maxUses: 10 })
    const code = ((await invitations.json()) as { invitations: Array<{ code: string }> }).invitations[0].code

    const first = await invitedRegister('taken', 'first@example.com', code)
    expect(first.status).toBe(201)

    const dupeUsername = await invitedRegister('taken', 'second@example.com', code)
    // N05: a taken mailbox never gets a fresh code, so the email-dupe attempt
    // stops at the proof stage; a fresh mailbox with a valid code reaches the
    // same non-distinguishing conflict for a taken username.
    const dupeEmail = await register({
      username: 'another',
      password: PASSWORD,
      email: 'first@example.com',
      inviteCode: code,
    })
    expect(dupeUsername.status).toBe(409)
    expect(dupeEmail.status).toBe(400)
    const usernameBody = await dupeUsername.json() as { error: { code: string; message: string } }
    expect(usernameBody.error.code).toBe('REGISTRATION_CONFLICT')
  })

  it('does not reveal that an email is already registered when sending a code', async () => {
    await setupAdmin()
    await putRegistrationMode(env.DB, 'open')
    await sendCode('member@example.com')
    await register({
      username: 'member',
      password: PASSWORD,
      email: 'member@example.com',
      code: codeFor('member@example.com'),
    })
    const before = sentCodes.length
    const response = await sendCode('member@example.com')
    expect(response.status).toBe(200)
    expect(sentCodes.length).toBe(before)
  })

  it('rejects an expired verification code', async () => {
    await setupAdmin()
    await putRegistrationMode(env.DB, 'open')
    await sendCode('late@example.com')
    await env.DB
      .prepare("UPDATE email_verifications SET expires_at = '2000-01-01T00:00:00.000Z' WHERE email_normalized = 'late@example.com'")
      .run()
    const attempted = await register({
      username: 'late',
      password: PASSWORD,
      email: 'late@example.com',
      code: codeFor('late@example.com'),
    })
    expect(attempted.status).toBe(410)
  })

  it('allows a fresh code after expiry while enforcing the resend cooldown', async () => {
    await setupAdmin()
    await putRegistrationMode(env.DB, 'open')
    expect((await sendCode('retry@example.com')).status).toBe(200)
    expect((await sendCode('retry@example.com')).status).toBe(429)
    await env.DB.prepare("UPDATE email_verifications SET expires_at = '2000-01-01T00:00:00.000Z' WHERE email_normalized = 'retry@example.com'").run()
    expect((await sendCode('retry@example.com')).status).toBe(200)
    expect(sentCodes).toHaveLength(2)
    expect((await register({ username: 'retry', password: PASSWORD, email: 'retry@example.com', code: codeFor('retry@example.com') })).status).toBe(201)
  })

  it('locks the code after five wrong attempts', async () => {
    await setupAdmin()
    await putRegistrationMode(env.DB, 'open')
    await sendCode('locked@example.com')
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const wrong = await register({
        username: 'locked',
        password: PASSWORD,
        email: 'locked@example.com',
        code: '000000',
      })
      expect(wrong.status).toBe(401)
    }
    const correct = await register({
      username: 'locked',
      password: PASSWORD,
      email: 'locked@example.com',
      code: codeFor('locked@example.com'),
    })
    expect(correct.status).toBe(429)
  })
})

describe('email domain whitelist', () => {
  it('blocks non-whitelisted domains and is maintained through the admin API', async () => {
    await setupAdmin()
    const adminCookie = await login()
    await putRegistrationMode(env.DB, 'open')

    const added = await fetchApi('/api/admin/email-domains', withCookie(adminCookie, jsonRequest({ domain: 'Example.com' })))
    expect(added.status).toBe(201)
    expect(await added.json()).toEqual({ domain: 'example.com' })
    const duplicate = await fetchApi('/api/admin/email-domains', withCookie(adminCookie, jsonRequest({ domain: 'example.com' })))
    expect(duplicate.status).toBe(409)
    const listed = await fetchApi('/api/admin/email-domains', withCookie(adminCookie))
    expect(await listed.json()).toEqual({ domains: ['example.com'] })

    expect((await sendCode('a@other.org')).status).toBe(403)
    expect((await sendCode('a@example.com')).status).toBe(200)

    const removed = await fetchApi(
      '/api/admin/email-domains/example.com',
      withCookie(adminCookie, { method: 'DELETE', headers: { origin: TEST_ORIGIN } }),
    )
    expect(removed.status).toBe(204)
    expect((await sendCode('a@other.org')).status).toBe(200)
    const missing = await fetchApi(
      '/api/admin/email-domains/example.com',
      withCookie(adminCookie, { method: 'DELETE', headers: { origin: TEST_ORIGIN } }),
    )
    expect(missing.status).toBe(404)
    const audits = await env.DB.prepare(`SELECT action, json_extract(detail, '$.source') AS source
      FROM audit_logs WHERE target_id='example.com' ORDER BY action`).all()
    expect(audits.results).toEqual([
      { action: 'email_domains_create', source: 'web' },
      { action: 'email_domains_delete', source: 'web' },
    ])
  })

  it('rejects whitelist changes from non-admins', async () => {
    await setupAdmin()
    await putRegistrationMode(env.DB, 'open')
    await sendCode('plain@example.com')
    const created = await register({
      username: 'plain',
      password: PASSWORD,
      email: 'plain@example.com',
      code: codeFor('plain@example.com'),
    })
    expect(created.status).toBe(201)
    const userCookie = await login('plain', PASSWORD)
    const attempted = await fetchApi('/api/admin/email-domains', withCookie(userCookie, jsonRequest({ domain: 'x.com' })))
    expect(attempted.status).toBe(403)
    const attemptedCodes = await adminInvitations(userCookie, { type: 'multi' })
    expect(attemptedCodes.status).toBe(403)
  })
})

describe('invitation codes', () => {
  it('requires a code in invite mode and enforces a multi code use limit', async () => {
    await setupAdmin()
    const adminCookie = await login()
    await putRegistrationMode(env.DB, 'invite')

    const missing = await register({
      username: 'one',
      password: PASSWORD,
      email: 'one@example.com',
    })
    expect(missing.status).toBe(400)
    const garbage = await register({
      username: 'one',
      password: PASSWORD,
      email: 'one@example.com',
      inviteCode: 'not-a-real-code',
    })
    expect(garbage.status).toBe(400)

    const createdResponse = await adminInvitations(adminCookie, { type: 'multi', maxUses: 2 })
    expect(createdResponse.status).toBe(201)
    const created = await createdResponse.json() as { invitations: Array<{ code: string; prefix: string }> }
    const code = created.invitations[0].code
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/)

    const listedResponse = await fetchApi('/api/admin/invitations', withCookie(adminCookie))
    const listed = await listedResponse.json() as { invitations: Array<Record<string, unknown>> }
    expect(listed.invitations).toHaveLength(1)
    expect(listed.invitations[0].prefix).toBe(code.slice(0, 8))
    expect(listed.invitations[0].usedCount).toBe(0)
    expect(JSON.stringify(listed)).not.toContain(code)

    for (const [username, email] of [['one', 'one@example.com'], ['two', 'two@example.com']] as const) {
      const response = await invitedRegister(username, email, code)
      expect(response.status).toBe(201)
    }

    const exhausted = await register({
      username: 'three',
      password: PASSWORD,
      email: 'three@example.com',
      inviteCode: code,
    })
    expect(exhausted.status).toBe(409)
    expect((await exhausted.json() as { error: { code: string } }).error.code).toBe('INVITE_CODE_EXHAUSTED')

    const after = await (await fetchApi('/api/admin/invitations', withCookie(adminCookie))).json() as {
      invitations: Array<{ usedCount: number; remaining: number }>
    }
    expect(after.invitations[0].usedCount).toBe(2)
    expect(after.invitations[0].remaining).toBe(0)
  })

  it('issues batch codes that each work exactly once', async () => {
    await setupAdmin()
    const adminCookie = await login()
    await putRegistrationMode(env.DB, 'invite')

    const createdResponse = await adminInvitations(adminCookie, { type: 'batch', count: 3 })
    expect(createdResponse.status).toBe(201)
    const created = await createdResponse.json() as { invitations: Array<{ code: string; type: string }> }
    expect(created.invitations).toHaveLength(3)
    expect(created.invitations.every((entry) => entry.type === 'single')).toBe(true)

    const code = created.invitations[0].code
    const first = await invitedRegister('batch1', 'batch1@example.com', code)
    expect(first.status).toBe(201)

    const reuse = await register({
      username: 'batch2',
      password: PASSWORD,
      email: 'batch2@example.com',
      inviteCode: code,
    })
    expect(reuse.status).toBe(409)
    expect(await countRows('invite_code_redemptions')).toBe(1)
  })

  it('generates an invite, registers with the captured email code, and the new account can log in', async () => {
    await setupAdmin()
    const adminCookie = await login()
    await putRegistrationMode(env.DB, 'invite')
    const createdResponse = await adminInvitations(adminCookie, { type: 'batch', count: 1 })
    expect(createdResponse.status).toBe(201)
    const created = await createdResponse.json() as { invitations: Array<{ code: string }> }
    const inviteCode = created.invitations[0].code
    const registered = await invitedRegister('invitee', 'invitee@example.com', inviteCode)
    expect(registered.status).toBe(201)
    expect(sentCodes.some((entry) => entry.to === 'invitee@example.com' && entry.code.length === 6)).toBe(true)
    const session = await login('invitee', PASSWORD)
    const me = await fetchApi('/api/account', withCookie(session))
    expect(me.status).toBe(200)
    await expect(me.json()).resolves.toMatchObject({ user: { username: 'invitee', role: 'user' } })
    const reused = await invitedRegister('invitee2', 'invitee2@example.com', inviteCode)
    expect(reused.status).toBe(409)
  })

  it('disables a code through DELETE and rejects an expired code', async () => {
    await setupAdmin()
    const adminCookie = await login()
    await putRegistrationMode(env.DB, 'invite')

    const createdResponse = await adminInvitations(adminCookie, { type: 'multi' })
    const created = await createdResponse.json() as { invitations: Array<{ id: string; code: string }> }
    const disabled = await fetchApi(
      `/api/admin/invitations/${created.invitations[0].id}`,
      withCookie(adminCookie, { method: 'DELETE', headers: { origin: TEST_ORIGIN } }),
    )
    expect(disabled.status).toBe(204)

    const blocked = await register({
      username: 'late',
      password: PASSWORD,
      email: 'late@example.com',
      inviteCode: created.invitations[0].code,
    })
    expect(blocked.status).toBe(409)
    expect((await blocked.json() as { error: { code: string } }).error.code).toBe('INVITE_CODE_DISABLED')

    const expiredResponse = await adminInvitations(adminCookie, {
      type: 'multi',
      expiresAt: '2000-01-01T00:00:00.000Z',
    })
    const expired = await expiredResponse.json() as { invitations: Array<{ code: string }> }
    const expiredAttempt = await register({
      username: 'gone',
      password: PASSWORD,
      email: 'gone@example.com',
      inviteCode: expired.invitations[0].code,
    })
    expect(expiredAttempt.status).toBe(410)
  })

  it('distinguishes invalid, disabled and exhausted codes and only deletes unused disabled codes', async () => {
    await setupAdmin()
    const cookie = await login()
    await putRegistrationMode(env.DB, 'invite')
    const attempt = (code: string, name: string) => register({ username: name, password: PASSWORD, email: `${name}@example.com`, inviteCode: code })
    const invalid = await attempt('X'.repeat(43), 'invalid')
    expect((await invalid.json() as { error: { code: string } }).error.code).toBe('INVALID_INVITE_CODE')
    const made = await adminInvitations(cookie, { type: 'batch', count: 2 })
    const { invitations } = await made.json() as { invitations: Array<{ id: string; code: string }> }
    const disable = (id: string) => fetchApi(`/api/admin/invitations/${id}`, withCookie(cookie, { method: 'DELETE', headers: { origin: TEST_ORIGIN } }))
    const remove = (id: string) => fetchApi(`/api/admin/invitations/${id}/delete`, withCookie(cookie, jsonRequest({})))
    expect((await remove(invitations[0].id)).status).toBe(409)
    await disable(invitations[0].id)
    const disabled = await attempt(invitations[0].code, 'disabled')
    expect((await disabled.json() as { error: { code: string } }).error.code).toBe('INVITE_CODE_DISABLED')
    expect((await remove(invitations[0].id)).status).toBe(204)
    expect((await invitedRegister('first', 'first@example.com', invitations[1].code)).status).toBe(201)
    const exhausted = await attempt(invitations[1].code, 'second')
    expect((await exhausted.json() as { error: { code: string } }).error.code).toBe('INVITE_CODE_EXHAUSTED')
    await disable(invitations[1].id)
    expect((await remove(invitations[1].id)).status).toBe(409)
    expect(await countRows('invite_code_redemptions')).toBe(1)
  })

  it('creates exactly one account when the same single-use code is submitted concurrently', async () => {
    await setupAdmin()
    const adminCookie = await login()
    await putRegistrationMode(env.DB, 'invite')

    const createdResponse = await adminInvitations(adminCookie, { type: 'batch', count: 1 })
    const created = await createdResponse.json() as { invitations: Array<{ code: string }> }
    const code = created.invitations[0].code

    const attempt = (username: string, email: string) => invitedRegister(username, email, code)
    const [first, second] = await Promise.all([
      attempt('racer1', 'racer1@example.com'),
      attempt('racer2', 'racer2@example.com'),
    ])
    const statuses = [first.status, second.status].sort()
    expect(statuses[0]).toBe(201)
    expect(statuses[1]).toBeGreaterThanOrEqual(400)
    expect(await countRows('users')).toBe(2) // admin + exactly one racer
    expect(await countRows('invite_code_redemptions')).toBe(1)
    const inviteRow = await env.DB.prepare('SELECT used_count FROM invite_codes').first<{ used_count: number }>()
    expect(inviteRow?.used_count).toBe(1)
  })

  it('creates exactly one account when the same registration is submitted twice concurrently', async () => {
    await setupAdmin()
    await putRegistrationMode(env.DB, 'invite')
    const adminCookie = await login()
    const createdResponse = await adminInvitations(adminCookie, { type: 'multi', maxUses: 5 })
    const created = await createdResponse.json() as { invitations: Array<{ code: string }> }

    const sent = await sendCode('dupe@example.com')
    expect(sent.status).toBe(200)
    const payload = {
      username: 'dupe',
      password: PASSWORD,
      email: 'dupe@example.com',
      inviteCode: created.invitations[0].code,
      code: codeFor('dupe@example.com'),
    }
    const [first, second] = await Promise.all([register(payload), register(payload)])
    const statuses = [first.status, second.status].sort()
    expect(statuses[0]).toBe(201)
    expect(statuses[1]).toBeGreaterThanOrEqual(400)
    const userCount = await env.DB
      .prepare("SELECT COUNT(*) AS count FROM users WHERE username = 'dupe'")
      .first<{ count: number }>()
    expect(userCount?.count).toBe(1)
  })
})

describe('qualification registration guarantees', () => {
  it('N05: an invite code alone no longer marks the chosen email verified; the email OTP is required first', async () => {
    await setupAdmin()
    await putRegistrationMode(env.DB, 'invite')
    const cookie = await login()
    const response = await adminInvitations(cookie, { type: 'multi', maxUses: 2 })
    expect(response.status).toBe(201)
    const { invitations } = await response.json() as { invitations: Array<{ code: string }> }

    // Invite without an email code: rejected before any account is created.
    const noCode = await register({ username: 'chosen', password: PASSWORD, email: 'chosen@example.com', inviteCode: invitations[0].code })
    expect(noCode.status).toBe(400)
    expect((await noCode.json() as { error: { code: string } }).error.code).toBe('NO_PENDING_CODE')
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM users WHERE username = 'chosen'").first<{ count: number }>()).toMatchObject({ count: 0 })

    // Invite plus a verified email code: account created with a verified email.
    const created = await invitedRegister('chosen', 'chosen@example.com', invitations[0].code)
    expect(created.status).toBe(201)
    const row = await env.DB.prepare("SELECT email_verified_at FROM users WHERE username = 'chosen'").first<{ email_verified_at: string }>()
    expect(row?.email_verified_at).toBeTruthy()
    expect(sentCodes.some(entry => entry.to === 'chosen@example.com')).toBe(true)
    expect((await fetchApi('/api/login', jsonRequest({ identifier: 'chosen@example.com', password: PASSWORD }))).status).toBe(200)
  })

  it('N05: send-code is available in invite mode (email OTP is always required)', async () => {
    await setupAdmin()
    await putRegistrationMode(env.DB, 'invite')
    const sent = await sendCode('invitee@example.com')
    expect(sent.status).toBe(200)
    expect(sentCodes.some(entry => entry.to === 'invitee@example.com')).toBe(true)
  })

  it('rolls back invite consumption and redemption if the account insert fails', async () => {
    await setupAdmin()
    await putRegistrationMode(env.DB, 'invite')
    const response = await adminInvitations(await login(), { type: 'batch', count: 1 })
    const { invitations } = await response.json() as { invitations: Array<{ code: string; id: string }> }
    await env.DB.prepare("CREATE TRIGGER fail_registration BEFORE INSERT ON users WHEN NEW.username = 'failuser' BEGIN SELECT RAISE(ABORT, 'injected insert failure'); END").run()
    try {
      const sent = await sendCode('failed@example.com')
      expect(sent.status).toBe(200)
      const failed = await register({ username: 'failuser', password: PASSWORD, email: 'failed@example.com', inviteCode: invitations[0].code, code: codeFor('failed@example.com') })
      expect(failed.status).toBe(500)
      const row = await env.DB.prepare('SELECT used_count FROM invite_codes WHERE id = ?').bind(invitations[0].id).first<{ used_count: number }>()
      expect(row?.used_count).toBe(0)
      expect(await countRows('invite_code_redemptions')).toBe(0)
    } finally {
      await env.DB.prepare('DROP TRIGGER fail_registration').run()
    }
    expect((await invitedRegister('recovered', 'recovered@example.com', invitations[0].code)).status).toBe(201)
  })

  it('keeps the whitelist for invited registrations and requires verification without a code in open mode', async () => {
    await setupAdmin()
    const cookie = await login()
    await putRegistrationMode(env.DB, 'open')
    const response = await adminInvitations(cookie, { type: 'multi' })
    const { invitations } = await response.json() as { invitations: Array<{ code: string }> }
    const payload = { username: 'allowed', password: PASSWORD, email: 'allowed@example.com' }
    expect((await register(payload)).status).toBe(400)
    await env.DB.prepare("INSERT INTO allowed_email_domains (domain, created_at) VALUES ('example.com', ?)").bind(new Date().toISOString()).run()
    expect((await register({ ...payload, email: 'blocked@outside.example', inviteCode: invitations[0].code })).status).toBe(403)
    expect((await invitedRegister('allowed', 'allowed@example.com', invitations[0].code)).status).toBe(201)
    await putRegistrationMode(env.DB, 'closed')
    expect((await register({ ...payload, username: 'closed', email: 'closed@example.com', inviteCode: invitations[0].code })).status).toBe(403)
  })
})

describe('legacy invitation compatibility', () => {
  it('ignores the old reserved username and uses the shared one-use registration transaction', async () => {
    await setupAdmin()
    await putRegistrationMode(env.DB, 'invite')
    const { hashToken } = await import('../../../worker/platform/crypto')
    const token = 'L'.repeat(43)
    const hash = await hashToken(token)
    await env.DATA.put(`invite:${hash}`, JSON.stringify({ schemaVersion: 1, userId: 'usr_999', username: 'reserved', createdAt: new Date().toISOString(), expiresAt: '2099-01-01T00:00:00.000Z' }))
    const response = await invitedRegister('selfchosen', 'selfchosen@example.com', token)
    expect(response.status).toBe(201)
    expect(sentCodes.some(entry => entry.to === 'selfchosen@example.com')).toBe(true)
    expect(await env.DATA.get(`invite:${hash}`)).toBeNull()
    const row = await env.DB.prepare('SELECT used_count FROM invite_codes WHERE id = ?').bind(hash).first<{ used_count: number }>()
    expect(row?.used_count).toBe(1)
    expect((await register({ username: 'another', password: PASSWORD, email: 'another@example.com', inviteCode: token })).status).toBe(409)
    expect((await fetchApi(`/api/invites/${token}`, jsonRequest({ password: PASSWORD }))).status).toBe(410)
  })
})


it('issues invitations through both entries with one audit and one-time panel delivery', async () => {
  await setupAdmin()
  const cookie = await login()
  const web = await adminInvitations(cookie, { type: 'multi', maxUses: 2 })
  expect(web.status).toBe(201)
  const { invitations } = await web.json<{ invitations: { id: string; code: string; link: string }[] }>()
  expect(invitations).toEqual([expect.objectContaining({ type: 'multi', maxUses: 2, expiresAt: null })])
  expect(invitations[0].link).toContain(invitations[0].code)

  const db = env.DB
  for (const migration of [mcpMigration, tasksMigration, navMigration, shortcutsMigration]) {
    await db.batch(splitSqlStatements(migration).map(sql => db.prepare(sql)))
  }
  const now = Date.now()
  const grant = 'registration-test'
  const bearer = 'a'.repeat(64)
  const resource = 'http://127.0.0.1:49158/mcp'
  await db.prepare("INSERT INTO system_settings(key,value,updated_at) VALUES ('mcp_enabled','true',?)")
    .bind(new Date(now).toISOString()).run()
  await db.prepare(`INSERT INTO mcp_grants(id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
    SELECT ?, id, session_version, 'subpanel-sdk-local', ?, ?, '{"users":"all"}', ?, ? FROM users WHERE role='admin'`)
    .bind(grant, resource, JSON.stringify(['invitations.create',
      'invitations.disable', 'invitations.delete_permanent', 'registration.email_domains.create',
      'registration.email_domains.delete', 'registration.mode.write', 'registration.domain_restriction.write', 'domains.read', 'site_settings.read', 'content.app_downloads.read', 'content.app_downloads.write',
      'content.user_navigation.read', 'content.user_navigation.write', 'content.home_shortcuts.read',
      'content.home_shortcuts.write', 'content.subscription_platforms.read', 'content.subscription_platforms.write']), now + 300_000, now).run()
  await db.prepare('INSERT INTO mcp_tokens(digest,grant_id,kind,expires_at) VALUES (?,?,?,?)')
    .bind(await tokenDigest(bearer), grant, 'access', now + 300_000).run()

  async function call<T>(name: string, args: Record<string, unknown>) {
    const response = await exports.default.fetch(resource, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name, arguments: args } }),
    })
    expect(response.status).toBe(200)
    return (await response.json<{ result: { structuredContent?: T; content: { text: string }[] } }>()).result
  }

  const issue = (maxUses: number) => call<{
    deliveryId: string; invitations: { id: string; type: string; maxUses: number }[]
  }>('invitations_create', { key: 'issue-1', type: 'multi', maxUses })
  const [first, retry] = await Promise.all([issue(2), issue(2)])
  expect(retry).toEqual(first)
  const result = first.structuredContent!
  expect(result.invitations).toEqual([expect.objectContaining({ type: 'multi', maxUses: 2 })])
  expect(JSON.stringify(await issue(3))).toContain('IDEMPOTENCY_CONFLICT')

  const path = '/api/admin/plan-deliveries/' + result.deliveryId
  const storedPayload = await db.prepare('SELECT payload FROM mcp_sensitive_deliveries WHERE id=?')
    .bind(result.deliveryId).first<string>('payload')
  expect(JSON.parse(storedPayload!)).toMatchObject({ encrypted: { algorithm: 'AES-GCM' } })
  const delivery = await fetchApi(path, withCookie(cookie, { method: 'POST', headers: { origin: TEST_ORIGIN } }))
  expect(delivery.status).toBe(200)
  const { codes } = await delivery.json<{ codes: { id: string; code: string; link: string }[] }>()
  expect(codes[0].id).toBe(result.invitations[0].id)
  expect(codes[0].link).toContain(codes[0].code)
  expect(storedPayload).not.toContain(codes[0].code)
  expect(JSON.stringify(first)).not.toContain(codes[0].code)
  expect(await db.prepare('SELECT token_hash FROM invite_codes WHERE id=?').bind(codes[0].id).first('token_hash'))
    .toBe(await hashToken(codes[0].code))
  expect(await countRows('invite_codes')).toBe(2)
  expect((await fetchApi(path, withCookie(cookie, { method: 'POST', headers: { origin: TEST_ORIGIN } }))).status).toBe(409)
  // N06: a plain GET no longer triggers the one-time consumption.
  expect((await fetchApi(path, withCookie(cookie))).status).not.toBe(200)
  expect(await db.prepare('SELECT payload FROM mcp_sensitive_deliveries WHERE id=?')
    .bind(result.deliveryId).first('payload')).toBe('null')

  const audits = await db.prepare("SELECT detail FROM audit_logs WHERE action='invitations_create' AND target_id IN (?, ?)")
    .bind(invitations[0].id, result.invitations[0].id).all<{ detail: string }>()
  expect(audits.results.map(row => JSON.parse(row.detail).source).sort()).toEqual(['mcp', 'web'])
  expect(JSON.stringify(audits.results)).not.toContain(codes[0].code)
  expect(JSON.stringify(audits.results)).not.toContain(invitations[0].code)

  const admin = (path: string, method: string, body: unknown = {}) => fetchApi('/api/admin' + path,
    withCookie(cookie, method === 'DELETE' || method === 'GET'
      ? { method, headers: { origin: TEST_ORIGIN } } : jsonRequest(body, { method })))
  const compare = async (path: string, method: string, action: string,
    webInput: unknown, toolInput: Record<string, unknown>, expected: Record<string, unknown>, status = 200) => {
    const webResult = await admin(path, method, webInput)
    expect(webResult.status).toBe(status)
    if (status !== 204) expect(await webResult.json()).toEqual(expected)
    const result = await call(action, toolInput)
    expect(result.structuredContent).toEqual(status === 204 ? { ok: true } : expected)
  }

  await compare('/system/registration', 'PUT', 'system_registration_update', { mode: 'invite' }, { mode: 'invite' }, { mode: 'invite' })
  await compare('/system/domain-restriction', 'PUT', 'system_domain_restriction_update', { enabled: false }, { enabled: false }, { enabled: false })
  const addDomain = await admin('/email-domains', 'POST', { domain: 'web-registration.example' })
  expect(addDomain.status).toBe(201)
  expect(await addDomain.json()).toEqual({ domain: 'web-registration.example' })
  expect((await call('email_domains_create', { domain: 'agent-registration.example', key: 'domain-1' })).structuredContent)
    .toEqual({ domain: 'agent-registration.example' })
  await compare('/email-domains/web-registration.example', 'DELETE', 'email_domains_delete',
    undefined, { domain: 'agent-registration.example' }, {}, 204)

  const webId = invitations[0].id
  const mcpId = codes[0].id
  await compare('/invitations/' + webId, 'DELETE', 'invitations_delete', undefined, { id: mcpId }, {}, 204)
  const purge = 'invitations_delete_permanent'
  expect(JSON.stringify(await call(purge, { id: mcpId, confirmed: true }))).toContain('VALIDATION_FAILED')
  const preview = (await call<{ approvalId: string }>(purge, { id: mcpId })).structuredContent!
  expect(preview).toMatchObject({ state: 'approval_required', id: mcpId, approvalUrl: expect.stringContaining(preview.approvalId) })
  const approvalPath = '/system/agent/approvals/' + preview.approvalId
  expect(JSON.stringify(await call(purge, { id: mcpId, approvalId: preview.approvalId }))).toContain('APPROVAL_EXPIRED')
  const view = await admin(approvalPath, 'GET')
  expect(view.status).toBe(200)
  expect(await view.json()).toMatchObject({ actionId: purge, targetId: mcpId })
  expect((await admin(approvalPath, 'POST')).status).toBe(200)
  expect(JSON.stringify(await call(purge, { id: webId, approvalId: preview.approvalId }))).toContain('APPROVAL_EXPIRED')
  await db.prepare('UPDATE invite_codes SET max_uses=3 WHERE id=?').bind(mcpId).run()
  expect(JSON.stringify(await call(purge, { id: mcpId, approvalId: preview.approvalId }))).toContain('APPROVAL_EXPIRED')
  const fresh = (await call<{ approvalId: string }>(purge, { id: mcpId })).structuredContent!
  expect((await admin('/system/agent/approvals/' + fresh.approvalId, 'POST')).status).toBe(200)
  expect((await admin('/invitations/' + webId + '/delete', 'POST')).status).toBe(204)
  expect((await call(purge, { id: mcpId, approvalId: fresh.approvalId })).structuredContent).toEqual({ state: 'deleted', id: mcpId })
  expect(JSON.stringify(await call(purge, { id: mcpId, approvalId: fresh.approvalId }))).toContain('APPROVAL_EXPIRED')
  expect(await db.prepare('SELECT count(*) AS count FROM invite_codes WHERE id IN (?, ?)').bind(webId, mcpId).first('count')).toBe(0)
  const writes = await db.prepare(`SELECT action, json_extract(detail,'$.source') AS source, count(*) AS count
    FROM audit_logs WHERE rowid > (SELECT min(rowid) FROM audit_logs WHERE action='invitations_create' AND target_id=?)
    AND action IN ('invitations_delete_permanent','invitations_delete',
      'email_domains_create','email_domains_delete','system_registration_update','domain.restriction')
    GROUP BY action, source ORDER BY action, source`).bind(webId).all<{ action: string; source: string; count: number }>()
  expect(writes.results).toHaveLength(12)
  for (const row of writes.results) {
    expect(row.count).toBe(1)
    expect(['web', 'mcp']).toContain(row.source)
  }


  for (const [path, tool, items] of [
    ['/system/user-navigation', 'system_user_navigation_update', ['home', 'me']],
    ['/system/home-shortcuts', 'system_home_shortcuts_update', []],
  ] as const) {
    const first = await admin(path, 'PUT', { expectedRevision: 0, items })
    expect(first.status).toBe(200)
    const web = await first.json<{ revision: number }>()
    expect(web).toMatchObject({ revision: 1, items })
    const delegated = await call(tool, { expectedRevision: 1, items })
    expect(delegated.structuredContent).toEqual({ ...web, revision: 2 })
    expect((await (await admin(path, 'GET')).json())).toEqual(delegated.structuredContent)
    expect((await call(tool, { expectedRevision: 1, items })).structuredContent).toBeUndefined()
  }
  const platforms = { platforms: [{ platform: 'auto', displayName: '自动', enabled: true, sortOrder: 0, renderer: 'auto' }] }
  const platformPath = '/system/subscription-platforms'
  const platformTool = 'system_subscription_platforms_update'
  const saved = await admin(platformPath, 'PUT', { ...platforms, expectedRevision: 0 })
  expect(saved.status).toBe(200)
  expect(await saved.json()).toEqual({ ...platforms, revision: 1 })
  expect((await call(platformTool, { ...platforms, expectedRevision: 0 })).structuredContent).toBeUndefined()
  expect((await call(platformTool, { ...platforms, expectedRevision: 1 })).structuredContent).toEqual({ ...platforms, revision: 2 })
  for (const setting of ['user-navigation', 'home-shortcuts', 'subscription-platforms']) {
    const audits = await db.prepare(`SELECT json_extract(detail,'$.source') AS source
      FROM audit_logs WHERE action=? ORDER BY source`).bind('put.system.' + setting).all()
    expect(audits.results).toEqual([{ source: 'mcp' }, { source: 'web' }])
  }

  for (const [path, name, input] of [
    ['/system/domains', 'system_domains_list', {}],
    ['/system/domains?purpose=panel', 'system_domains_list', { purpose: 'panel' }],
    ['/site/settings', 'site_settings_list', {}],
    ['/system/home-shortcuts', 'system_home_shortcuts_list', {}],
    ['/system/user-navigation', 'system_user_navigation_list', {}],
    ['/system/subscription-platforms', 'system_subscription_platforms_list', {}],
  ] as const) {
    const webResult = await admin(path, 'GET')
    expect(webResult.status).toBe(200)
    const webBody = await webResult.json<{ settings?: Record<string, unknown> }>()
    const delegated = (await call(name, input)).structuredContent
    if (name === 'site_settings_list') {
      const { logoAssetId, logoDarkAssetId, faviconAssetId, accentColor, supportUrl, contactEmail,
        footerText, defaultLocale, indexingEnabled, trustedProxies, ...mcpSettings } = webBody.settings!
      expect({ logoAssetId, logoDarkAssetId, faviconAssetId, accentColor, supportUrl, contactEmail,
        footerText, defaultLocale, indexingEnabled, trustedProxies }).toEqual({
        logoAssetId: null, logoDarkAssetId: null, faviconAssetId: null, accentColor: '', supportUrl: '', contactEmail: '',
        footerText: '', defaultLocale: 'zh-CN', indexingEnabled: false, trustedProxies: [],
      })
      expect(delegated).toEqual({ settings: mcpSettings })
      expect(webResult.headers.get('etag')).toBe(JSON.stringify(String(mcpSettings.version)))
    } else {
      expect(delegated).toEqual(webBody)
    }
  }

})

describe('F07 send-code mode gating and cross-recipient quotas', () => {
  it('N05: send-code stays available in invite mode because the email OTP is always required', async () => {
    await setupAdmin()
    await putRegistrationMode(env.DB, 'invite')
    const response = await sendCode('someone@example.com')
    expect(response.status).toBe(200)
    expect(sentCodes.some(entry => entry.to === 'someone@example.com')).toBe(true)
    await putRegistrationMode(env.DB, 'closed')
    const closed = await sendCode('other@example.com')
    expect(closed.status).toBe(403)
    expect((await closed.json() as { error: { code: string } }).error.code).toBe('REGISTRATION_CLOSED')
  })

  it('enforces the source, global and per-mailbox quotas', async () => {
    await setupAdmin()
    await putRegistrationMode(env.DB, 'open')
    const nowSeconds = Math.floor(Date.now() / 1_000)
    const windowStart = Math.floor(nowSeconds / 3600) * 3600
    const seed = (bucket: string, subject: string, count: number) => env.DB.prepare(
      'INSERT INTO rate_limits (bucket, subject, window_start, count, expires_at) VALUES (?, ?, ?, ?, ?)',
    ).bind(bucket, subject, windowStart, count, windowStart + 3600).run()

    await seed('register_send_source', 'unknown', 20)
    expect((await sendCode('a@example.com')).status).toBe(429)
    await env.DB.prepare('DELETE FROM rate_limits').run()

    await seed('register_send_global', 'global', 100)
    expect((await sendCode('b@example.com')).status).toBe(429)
    await env.DB.prepare('DELETE FROM rate_limits').run()

    await seed('register_send', 'c@example.com', 5)
    expect((await sendCode('c@example.com')).status).toBe(429)
    await env.DB.prepare('DELETE FROM rate_limits').run()

    expect((await sendCode('d@example.com')).status).toBe(200)
    expect(sentCodes.filter((entry) => entry.to === 'd@example.com')).toHaveLength(1)
  })

  it('issues exactly one code under concurrent send-code requests (atomic cooldown commit)', async () => {
    await setupAdmin()
    await putRegistrationMode(env.DB, 'open')
    const results = await Promise.all([
      sendCode('race@example.com'),
      sendCode('race@example.com'),
      sendCode('race@example.com'),
    ])
    expect(results.filter((response) => response.status === 200)).toHaveLength(1)
    expect(results.filter((response) => response.status === 429)).toHaveLength(2)
    expect(sentCodes.filter((entry) => entry.to === 'race@example.com')).toHaveLength(1)
  })
})

describe('F09 submit-time registration policy revalidation', () => {
  it('rejects registration when the mode flips to closed during submission and consumes no code', async () => {
    await setupAdmin()
    await putRegistrationMode(env.DB, 'open')
    expect((await sendCode('flip@example.com')).status).toBe(200)
    const code = codeFor('flip@example.com')
    const pending = register({ username: 'flipper', password: PASSWORD, email: 'flip@example.com', code })
    // Flip the mode while the request is in flight (the PBKDF2 window keeps the
    // submit-time guard inside the same transaction as code consumption).
    await putRegistrationMode(env.DB, 'closed')
    const response = await pending
    expect(response.status).toBe(403)
    expect((await response.json() as { error: { code: string } }).error.code).toBe('REGISTRATION_CLOSED')
    const user = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind('flipper').first<{ id: string }>()
    expect(user).toBeNull()
    const verification = await env.DB.prepare(
      "SELECT consumed_at FROM email_verifications WHERE email_normalized = 'flip@example.com'",
    ).first<{ consumed_at: string | null }>()
    expect(verification?.consumed_at).toBeNull()
  })

  it('rejects registration when the email domain is removed before submit', async () => {
    await setupAdmin()
    await putRegistrationMode(env.DB, 'open')
    await env.DB.prepare("INSERT INTO allowed_email_domains (domain, created_at) VALUES ('example.com', ?)")
      .bind(new Date().toISOString()).run()
    expect((await sendCode('listed@example.com')).status).toBe(200)
    const code = codeFor('listed@example.com')
    const pending = register({ username: 'listed', password: PASSWORD, email: 'listed@example.com', code })
    await env.DB.prepare("DELETE FROM allowed_email_domains WHERE domain = 'example.com'").run()
    await env.DB.prepare("INSERT INTO allowed_email_domains (domain, created_at) VALUES ('other.org', ?)")
      .bind(new Date().toISOString()).run()
    const response = await pending
    expect(response.status).toBe(403)
    expect((await response.json() as { error: { code: string } }).error.code).toBe('EMAIL_DOMAIN_NOT_ALLOWED')
    const user = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind('listed').first<{ id: string }>()
    expect(user).toBeNull()
  })
})

it('retries a registration ID collision without listing users', async () => {
  await setupAdmin()
  await putRegistrationMode(env.DB, 'open')
  const email = 'race@example.com'
  await sendCode(email)
  const sql: string[] = []
  let raced = false
  const DB = new Proxy(env.DB, {
    get(target, key) {
      if (key === 'prepare') return (query: string) => {
        sql.push(query)
        return target.prepare(query)
      }
      if (key === 'batch') return async (batch: D1PreparedStatement[]) => {
        if (!raced && sql.some(query => query.includes('INSERT INTO users'))) {
          raced = true
          await target.prepare(`INSERT INTO users
            (id, username, role, enabled, password_algorithm, password_iterations, password_salt,
             password_hash, session_version, created_at, updated_at)
            VALUES ('usr_2','winner','user',1,'PBKDF2-SHA-256',100000,'salt','hash',0,?,?)`)
            .bind(new Date().toISOString(), new Date().toISOString()).run()
        }
        return target.batch(batch)
      }
      return Reflect.get(target, key, target)
    },
  })
  const created = await registerUser({ DB, DATA: env.DATA }, { username: 'second', email, password: PASSWORD, code: codeFor(email) })
  expect(created.id).toBe('usr_3')
  expect(sql.join(' ')).not.toMatch(/FROM users ORDER BY/i)
})

it('keeps login failures across account cutover', async () => {
  await deleteSettings(env.DB, [ACCOUNTS_D1_READY_KEY])
  const attempt = () => fetchApi('/api/login', jsonRequest({ username: 'unknown', password: PASSWORD }))
  for (let i = 0; i < 10; i++) expect((await attempt()).status).toBe(401)
  await markModuleReady(env.DB, ACCOUNTS_D1_READY_KEY)
  expect((await attempt()).status).toBe(429)
})
