import { env, exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import migration from '../../../migrations/0050_mcp_admin.sql?raw'
import { tokenDigest } from '../../../worker/mcp/oauth'
import { installActivitySchema, splitSqlStatements } from './d1'
import { createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

const db = env.DB
const origin = 'http://127.0.0.1:49159'
const endpoint = new URL('/mcp', origin)
const grant = 'reaudit-n01-grant'
const access = 'c'.repeat(64)
const password = 'a synthetic test password'

const rpc = (method: string, params = {}) => exports.default.fetch(origin + '/mcp', {
  method: 'POST',
  headers: { authorization: `Bearer ${access}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
})
const call = (name: string, args: Record<string, unknown> = {}) => rpc('tools/call', { name, arguments: args })

const mcpResult = async (response: Response) => {
  expect(response.status).toBe(200)
  const body = await response.json<{ result: { isError?: boolean; structuredContent?: Record<string, unknown>; content?: { text: string }[] } }>()
  return body.result
}
const mcpErrorText = async (name: string, args: Record<string, unknown>) => {
  const result = await mcpResult(await call(name, args))
  expect(result.isError).toBe(true)
  return result.content?.[0].text ?? ''
}

const setPermissions = (names: string[]) => db.prepare('UPDATE mcp_grants SET permissions=?')
  .bind(JSON.stringify(names)).run()

async function fixtureUser(username: string) {
  const { user } = await (await createFixtureAccount(username, password)).json<{ user: { id: string } }>()
  return user.id
}

const userRow = (id: string) => db.prepare('SELECT role, enabled, email, email_verified_at FROM users WHERE id=?')
  .bind(id).first<{ role: string; enabled: number; email: string | null; email_verified_at: string | null }>()

const web = (cookie: string, path: string, body?: unknown) => exports.default.fetch(
  `${TEST_ORIGIN}/api/admin${path}`, withCookie(cookie, body === undefined ? {} : jsonRequest(body, { method: 'PATCH' })))
const errorCode = async (response: Response) => {
  const body = await response.json<{ error: { status: number; code: string } }>()
  return { status: response.status, code: body.error.code }
}

beforeEach(async () => {
  await setupContractedPlansAdmin()
  await installActivitySchema(db)
  await db.batch(splitSqlStatements(migration).map(sql => db.prepare(sql)))
  await db.prepare("INSERT INTO system_settings(key,value,updated_at) VALUES ('mcp_enabled','true',?)")
    .bind(new Date().toISOString()).run()
  const expiry = Date.now() + 300_000
  await db.prepare(`INSERT INTO mcp_grants (id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
    SELECT ?, id, session_version, 'subpanel-sdk-local', ?, ?, '{\"users\":\"all\"}', ?, ? FROM users WHERE id='usr_1'`)
    .bind(grant, endpoint.href, JSON.stringify(['users.read']), expiry, Date.now()).run()
  await db.prepare('INSERT INTO mcp_tokens(digest,grant_id,kind,expires_at) VALUES (?,?,?,?)')
    .bind(await tokenDigest(access), grant, 'access', expiry).run()
})

describe('N01: split user write permissions', () => {
  it('a legacy users.update grant can edit profile but cannot escalate, change email or toggle enabled', async () => {
    const userId = await fixtureUser('n01-legacy')
    await setPermissions(['users.update'])
    const profile = await mcpResult(await call('user_update', { userId, display_name: '旧权限备注' }))
    expect(profile.structuredContent).toMatchObject({ user: { id: userId, display_name: '旧权限备注' } })
    expect(await mcpErrorText('user_update_role', { userId, role: 'admin' })).toContain('FORBIDDEN')
    expect(await mcpErrorText('user_update_email', { userId, email: 'legacy@example.com' })).toContain('FORBIDDEN')
    expect(await mcpErrorText('user_update_enabled', { userId, enabled: false })).toContain('FORBIDDEN')
    expect(await mcpErrorText('user_update_email', { userId: 'usr_1', email: 'admin@example.com' })).toContain('FORBIDDEN')
    expect(await userRow(userId)).toMatchObject({ role: 'user', enabled: 1, email: null })
    expect(await userRow('usr_1')).toMatchObject({ role: 'admin', email: null })
  })

  it('users.role.update alone cannot promote; the independent users.admin.grant permission allows it', async () => {
    const userId = await fixtureUser('n01-role')
    await setPermissions(['users.role.update'])
    expect(await mcpErrorText('user_update_role', { userId, role: 'admin' })).toContain('FORBIDDEN')
    expect((await userRow(userId))?.role).toBe('user')
    await setPermissions(['users.role.update', 'users.admin.grant'])
    const promoted = await mcpResult(await call('user_update_role', { userId, role: 'admin' }))
    expect(promoted.structuredContent).toMatchObject({ user: { id: userId, role: 'admin' } })
    expect((await userRow(userId))?.role).toBe('admin')
  })

  it('users.email.update cannot change an admin email without users.admin.email.update', async () => {
    const userId = await fixtureUser('n01-mail')
    await setPermissions(['users.email.update'])
    const own = await mcpResult(await call('user_update_email', { userId, email: 'plain@example.com' }))
    expect(own.structuredContent).toMatchObject({ user: { id: userId, email: 'plain@example.com' } })
    expect(await mcpErrorText('user_update_email', { userId: 'usr_1', email: 'takeover@example.com' })).toContain('FORBIDDEN')
    expect((await userRow('usr_1'))?.email).toBeNull()
    await setPermissions(['users.email.update', 'users.admin.email.update'])
    const adminMail = await mcpResult(await call('user_update_email', { userId: 'usr_1', email: 'root@example.com' }))
    expect(adminMail.structuredContent).toMatchObject({ user: { id: 'usr_1', email: 'root@example.com' } })
    expect((await userRow('usr_1'))?.email_verified_at).not.toBeNull()
  })

  it('web administrator keeps full access through the combined endpoint and last-admin protection holds', async () => {
    const cookie = await login()
    const userId = await fixtureUser('n01-web')
    expect((await web(cookie, `/users/${userId}`, { role: 'admin' })).status).toBe(200)
    expect((await web(cookie, `/users/${userId}`, { enabled: false })).status).toBe(200)
    expect((await web(cookie, `/users/${userId}`, { email: 'web@example.com' })).status).toBe(200)
    expect((await web(cookie, `/users/${userId}`, { display_name: '面板备注' })).status).toBe(200)
    expect(await errorCode(await web(cookie, '/users/usr_1', { role: 'user' }))).toMatchObject({ status: 409, code: 'LAST_ADMIN' })
    expect(await errorCode(await web(cookie, '/users/usr_1', { enabled: false }))).toMatchObject({ status: 409, code: 'LAST_ADMIN' })
    expect(await errorCode(await web(cookie, `/users/${userId}`, {}))).toMatchObject({ status: 400, code: 'EMPTY_UPDATE' })
    expect((await userRow(userId))).toMatchObject({ role: 'admin', enabled: 0, email: 'web@example.com' })
  })
})
