import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import migration from '../../../migrations/0050_mcp_admin.sql?raw'
import { usersPassword, usersResetPassword } from '../../../worker/accounts/admin-actions'
import { tokenDigest } from '../../../worker/mcp/oauth'
import { splitSqlStatements } from './d1'
import { createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

const db = env.DB
const origin = 'http://127.0.0.1:49158'
const resource = `${origin}/mcp`
const grant = 'stage3-password'
const access = 'e'.repeat(64)
const password = 'panel entered password'
const permissions = ['users.password', 'users.password.reset']

const adminApi = (cookie: string, path: string, body?: unknown, method = 'GET') => exports.default.fetch(TEST_ORIGIN + '/api/admin' + path,
  withCookie(cookie, body === undefined && method === 'GET' ? { method } : jsonRequest(body ?? {}, { method })))
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const response = await exports.default.fetch(resource, {
    method: 'POST',
    headers: { authorization: `Bearer ${access}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const body = await response.json<{ result?: { structuredContent?: Record<string, unknown>; isError?: boolean; content?: { text: string }[] } }>()
  return { status: response.status, result: body.result }
}

beforeEach(async () => {
  await setupContractedPlansAdmin()
  const ready = await db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='mcp_grants'").first()
  if (!ready) await db.batch(splitSqlStatements(migration).map(sql => db.prepare(sql)))
  await db.batch([
    db.prepare('DELETE FROM mcp_tokens'),
    db.prepare('DELETE FROM mcp_grants'),
    db.prepare("DELETE FROM audit_logs WHERE action IN ('users_password','users_reset_password','post.system')"),
  ])
  const now = Date.now()
  await db.prepare("INSERT INTO system_settings(key,value,updated_at) VALUES ('mcp_enabled','true',?)")
    .bind(new Date(now).toISOString()).run()
  await db.prepare(`INSERT INTO mcp_grants (id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
    SELECT ?, id, session_version, 'subpanel-sdk-local', ?, ?, '{"users":"all"}', ?, ? FROM users WHERE role='admin'`)
    .bind(grant, resource, JSON.stringify(permissions), now + 300_000, now).run()
  await db.prepare('INSERT INTO mcp_tokens(digest,grant_id,kind,expires_at) VALUES (?,?,?,?)')
    .bind(await tokenDigest(access), grant, 'access', now + 300_000).run()
})

it('keeps password tool inputs limited to a short-lived reference', () => {
  for (const action of [usersPassword, usersResetPassword]) {
    expect(action.inputSchema.additionalProperties).toBe(false)
    expect(JSON.stringify(action.inputSchema)).not.toContain('newPassword')
    expect(JSON.stringify(action.inputSchema)).not.toContain('password"')
  }
})

it('keeps the web password responses and records one audit without the secret', async () => {
  const cookie = await login()
  await createFixtureAccount('member', 'member old password')
  const created = await db.prepare("SELECT id FROM users WHERE username='member'").first<{ id: string }>()
  const userId = created!.id
  const set = await adminApi(cookie, `/users/${userId}/password`, { newPassword: password }, 'POST')
  expect(set.status).toBe(200)
  const setBody = await set.json<{ user: { username: string } }>()
  expect(setBody).toEqual({ user: expect.objectContaining({ username: 'member' }) })
  expect(setBody).not.toHaveProperty('temporaryPassword')
  expect(JSON.stringify(setBody)).not.toContain(password)
  await login('member', password)
  const audits = await db.prepare("SELECT detail FROM audit_logs WHERE action='users_password' AND target_id=?").bind(userId).all<{ detail: string }>()
  expect(audits.results).toHaveLength(1)
  expect(JSON.parse(audits.results[0].detail).source).toBe('web')
  expect(audits.results[0].detail).not.toContain(password)

  const reset = await adminApi(cookie, `/users/${userId}/reset-password`, { newPassword: 'member reset password' }, 'POST')
  expect(reset.status).toBe(200)
  expect(await reset.json()).toMatchObject({ user: { username: 'member' }, temporaryPassword: 'member reset password' })
  const denied = await adminApi(cookie, '/users/usr_1/reset-password', { newPassword: 'another password 1' }, 'POST')
  expect(denied.status).toBe(409)
  expect(await denied.json()).toMatchObject({ error: { code: 'ADMIN_PASSWORD_SELF_SERVICE' } })
})

it('stages a reference in the panel and lets MCP use it once', async () => {
  const cookie = await login()
  await createFixtureAccount('delegate', 'delegate old password')
  const userId = (await db.prepare("SELECT id FROM users WHERE username='delegate'").first<{ id: string }>())!.id
  const staged = await adminApi(cookie, '/system/password-materials', { userId, actionId: 'users_password', newPassword: password }, 'POST')
  expect(staged.status).toBe(200)
  const ref = await staged.json<{ passwordRef: string; passwordHash: string; expiresAt: number }>()
  expect(ref.passwordRef).toMatch(/^[0-9a-f-]{36}$/)
  expect(ref.passwordHash).toMatch(/^[a-f0-9]{64}$/)
  expect(JSON.stringify(ref)).not.toContain(password)
  const stageAudit = await db.prepare("SELECT detail FROM audit_logs WHERE action='post.system'").all<{ detail: string }>()
  expect(stageAudit.results.every(row => !row.detail.includes(password))).toBe(true)

  const plaintext = await call('users_password', { userId, newPassword: password })
  expect(plaintext.result?.content?.[0].text).toContain('VALIDATION_FAILED')
  expect((await db.prepare('SELECT session_version FROM users WHERE id=?').bind(userId).first<{ session_version: number }>())?.session_version).toBe(0)

  const mismatch = await call('users_reset_password', { userId, passwordRef: ref.passwordRef, passwordHash: ref.passwordHash })
  expect(mismatch.result?.content?.[0].text).toContain('VALIDATION_FAILED')
  const again = await adminApi(cookie, '/system/password-materials', { userId, actionId: 'users_reset_password', newPassword: 'delegate reset password' }, 'POST')
  const resetRef = await again.json<{ passwordRef: string; passwordHash: string }>()
  const reset = await call('users_reset_password', { userId, passwordRef: resetRef.passwordRef, passwordHash: resetRef.passwordHash })
  expect(reset.result?.structuredContent).toMatchObject({ user: { username: 'delegate' } })
  expect(JSON.stringify(reset.result)).not.toContain('delegate reset password')
  expect(reset.result?.structuredContent).not.toHaveProperty('temporaryPassword')
  const replay = await call('users_reset_password', { userId, passwordRef: resetRef.passwordRef, passwordHash: resetRef.passwordHash })
  expect(replay.result?.content?.[0].text).toContain('VERSION_CONFLICT')
  await login('delegate', 'delegate reset password')
  const audits = await db.prepare("SELECT json_extract(detail,'$.source') AS source, detail FROM audit_logs WHERE action='users_reset_password' AND target_id=?").bind(userId).all<{ source: string; detail: string }>()
  expect(audits.results).toEqual([expect.objectContaining({ source: 'mcp' })])
  expect(audits.results[0].detail).not.toContain('delegate reset password')
})
