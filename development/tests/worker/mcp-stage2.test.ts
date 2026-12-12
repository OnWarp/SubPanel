import siteSettingsSql from '../../../migrations/0051_site_settings.sql?raw'
import planMcpSql from '../../../migrations/0052_plan_mcp_tasks.sql?raw'
import siteAssetsSql from '../../../migrations/0054_site_assets.sql?raw'
import maintenanceSql from '../../../migrations/0055_site_maintenance.sql?raw'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import migration from '../../../migrations/0050_mcp_admin.sql?raw'
import { EntitlementResolver, readPlanUser } from '../../../worker/plans/entitlements'
import tools from '../fixtures/admin-tools.json'
import { assignUserPlan } from '../../../worker/plans/admin-actions'
import { tokenDigest } from '../../../worker/mcp/oauth'
import { installActivitySchema, splitSqlStatements } from './d1'
import { createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

const db = env.DB
const origin = 'http://127.0.0.1:49158'
const endpoint = new URL('/mcp', origin)
const grant = 'stage2-test'
const access = 'a'.repeat(64)
const refresh = 'b'.repeat(64)
const password = 'a synthetic test password'
const permissions = ['users.read', 'users.purge', 'user_plans.assign']

const fetchMcp = (path: string, init?: RequestInit) => exports.default.fetch(origin + path, init)
const adminApi = (cookie: string, path: string, body?: unknown) => exports.default.fetch(TEST_ORIGIN + '/api/admin' + path,
  withCookie(cookie, body === undefined ? {} : jsonRequest(body, { method: 'POST' })))
const rpc = (method: string, params = {}, token = access) => fetchMcp('/mcp', {
  method: 'POST',
  headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
})
const call = (name: string, args: Record<string, unknown> = {}, token = access) => rpc('tools/call', { name, arguments: args }, token)
const refreshToken = (token = refresh) => fetchMcp('/oauth/token', {
  method: 'POST',
  body: new URLSearchParams({ client_id: 'subpanel-sdk-local', grant_type: 'refresh_token', refresh_token: token, resource: endpoint.href }),
})
const counts = () => db.prepare(`SELECT (SELECT count(*) FROM audit_logs) AS audits,
  (SELECT count(*) FROM mcp_approvals) AS approvals, (SELECT count(*) FROM mcp_cleanup_jobs) AS jobs,
  (SELECT count(*) FROM mcp_idempotency) AS assignments, (SELECT count(*) FROM user_plans) AS plans`).first()

async function fixtureUser(username: string) {
  const { user } = await (await createFixtureAccount(username, password)).json<{ user: { id: string } }>()
  return user.id
}

async function result(response: Response) {
  expect(response.status).toBe(200)
  const body = await response.json<{ result: { structuredContent?: Record<string, unknown>; isError?: boolean; content?: { text: string }[] } }>()
  return body.result
}

beforeEach(async () => {
  await setupContractedPlansAdmin()
  await installActivitySchema(db)
  await db.batch(splitSqlStatements(migration).map(sql => db.prepare(sql)))
  await db.prepare("INSERT INTO system_settings(key,value,updated_at) VALUES ('mcp_enabled','true',?)")
    .bind(new Date().toISOString()).run()
  const expiry = Date.now() + 300_000
  await db.prepare(`INSERT INTO mcp_grants (id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
    SELECT ?, id, session_version, 'subpanel-sdk-local', ?, ?, '{"users":"all"}', ?, ? FROM users WHERE id='usr_1'`)
    .bind(grant, endpoint.href, JSON.stringify(permissions), expiry, Date.now()).run()
  for (const [kind, token] of [['access', access], ['refresh', refresh]]) {
    await db.prepare('INSERT INTO mcp_tokens(digest,grant_id,kind,expires_at) VALUES (?,?,?,?)')
      .bind(await tokenDigest(token), grant, kind, expiry).run()
  }
})

it.each([
  ['demoted', "UPDATE users SET role='user' WHERE id='usr_1'"],
  ['disabled', "UPDATE users SET enabled=0 WHERE id='usr_1'"],
  ['session changed', "UPDATE users SET session_version=session_version+1 WHERE id='usr_1'"],
  ['revoked', 'UPDATE mcp_grants SET revoked_at=1'],
  ['paused', 'UPDATE mcp_grants SET paused_at=1'],
  ['disabled globally', "UPDATE system_settings SET value='false' WHERE key='mcp_enabled'"],
])('rejects cached credentials when %s', async (_label, sql) => {
  expect((await rpc('tools/list')).status).toBe(200)
  const before = await counts()
  await db.prepare(sql).run()
  expect((await rpc('tools/list')).status).toBe(401)
  expect((await call('user_search')).status).toBe(401)
  expect((await call('user_plan_assign')).status).toBe(401)
  expect((await refreshToken()).status).toBe(400)
  expect(await counts()).toEqual(before)
})

it('rejects expired access without creating tasks or audits', async () => {
  await db.prepare("UPDATE mcp_tokens SET expires_at=1 WHERE kind='access'").run()
  const before = await counts()
  expect((await call('user_search')).status).toBe(401)
  expect((await call('user_plan_assign')).status).toBe(401)
  expect(await counts()).toEqual(before)
})

it('revokes the grant on refresh replay and rejects the rotated credentials', async () => {
  const rotated = await refreshToken()
  expect(rotated.status).toBe(200)
  const tokens = await rotated.json<{ access_token: string; refresh_token: string }>()
  expect((await rpc('tools/list', {}, tokens.access_token)).status).toBe(200)
  expect((await refreshToken()).status).toBe(400)
  expect(await db.prepare('SELECT revoked_at FROM mcp_grants WHERE id=?').bind(grant).first('revoked_at')).toEqual(expect.any(Number))
  expect((await rpc('tools/list', {}, tokens.access_token)).status).toBe(401)
  expect((await call('user_search', {}, tokens.access_token)).status).toBe(401)
  expect((await refreshToken(tokens.refresh_token)).status).toBe(400)
})

it('enforces read-only permission in both discovery and the executor', async () => {
  await db.prepare("UPDATE mcp_grants SET permissions='[\"users.read\"]'").run()
  const client = new Client({ name: 'stage2-worker-test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(endpoint, {
    fetch: (input, init) => exports.default.fetch(new Request(input, init)),
    requestInit: { headers: { authorization: `Bearer ${access}` } },
  }))
  const before = await counts()
  try {
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['user_search'])
    expect(await client.callTool({ name: 'user_plan_assign' })).toMatchObject({
      isError: true, content: [{ text: expect.stringContaining('FORBIDDEN') }],
    })
    await expect(assignUserPlan.execute({}, {
      loadIdentity: async () => ({
        env, principal: { id: 'usr_1', username: 'admin', role: 'admin', sessionVersion: 0 },
        requestId: 'test', grantId: grant, grantRevision: 1, userScope: 'all',
      }),
      allows: async (_, action) => action.permission === 'users.read',
      checkVersion: async () => { throw new Error('Forbidden action reached execution') },
      audit: async () => { throw new Error('Forbidden action reached audit') },
    })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' })
    expect(await counts()).toEqual(before)
  } finally {
    await client.close()
  }
})

it('paginates scoped users by stable ID, projects public fields and audits each successful call once', async () => {
  const firstId = await fixtureUser('cursor-first')
  const secondId = await fixtureUser('cursor-second')
  await db.prepare("UPDATE users SET email='private@example.test' WHERE id=?").bind(firstId).run()
  const search = async (args: Record<string, unknown>) => result(await call('user_search', args))
  const first = await search({ q: 'cursor-', pageSize: 1 })
  expect(first.structuredContent).toEqual({ users: [{ id: firstId, username: 'cursor-first', role: 'user', enabled: true }],
    total: 2, page: 1, pageSize: 1, nextCursor: expect.any(String) })
  const second = await search({ q: 'cursor-', pageSize: 1, cursor: first.structuredContent?.nextCursor })
  expect(second.structuredContent).toEqual({ users: [{ id: secondId, username: 'cursor-second', role: 'user', enabled: true }],
    total: 2, page: 1, pageSize: 1 })
  expect((await search({ q: 'cursor-', pageSize: 1, page: 2 })).structuredContent).toEqual({ ...second.structuredContent, page: 2 })
  expect((await search({ q: 'private@example.test' })).structuredContent).toMatchObject({ users: [], total: 0 })
  expect((await search({ cursor: '!' })).content?.[0].text).toContain('INVALID_CURSOR')
  const { results } = await db.prepare("SELECT json_extract(detail,'$.source') AS source FROM audit_logs WHERE action='user_search' AND target_id=?")
    .bind(grant).all()
  expect(results).toEqual(Array.from({ length: 4 }, () => ({ source: 'mcp' })))

  await db.prepare('UPDATE mcp_grants SET resource_scope=?').bind(JSON.stringify({ users: [firstId] })).run()
  for (const name of ['user_plan_assign', 'user_purge']) {
    const args = { key: crypto.randomUUID(), assignment: { planId: 'missing', durationMode: 'inherit' } }
    const error = async (userId: string) => {
      const value = await result(await call(name, name === 'user_purge' ? { userId } : { ...args, userId }))
      expect(value.isError).toBe(true)
      const { code, retryable } = JSON.parse(value.content![0].text)
      return { code, retryable }
    }
    const hidden = await error(secondId)
    expect(hidden).toEqual({ code: 'OBJECT_NOT_FOUND', retryable: false })
    expect(await error('usr_999')).toEqual(hidden)
    await db.prepare('UPDATE mcp_grants SET resource_scope=?').bind(JSON.stringify({ users: [firstId, 'usr_999'] })).run()
    expect(await error('usr_999')).toEqual(hidden)
  }
  expect((await search({ q: 'cursor-second' })).structuredContent)
    .toEqual((await search({ q: 'missing-username' })).structuredContent)
})

it('keeps web search and plan assignment compatible with MCP assignment and records one audit per change', async () => {
  const webUser = await fixtureUser('compare-web')
  const mcpUser = await fixtureUser('compare-mcp')
  const cookie = await login()
  const webSearch = await adminApi(cookie, '/users?q=compare-web&page=1&pageSize=1')
  expect(webSearch.status).toBe(200)
  expect(await webSearch.json()).toMatchObject({ users: [{ id: webUser, username: 'compare-web' }], total: 1, page: 1, pageSize: 1 })
  const groupResponse = await adminApi(cookie, '/catalog/groups', { name: 'test group', sourceIds: [], includedNodeIds: [], excludedNodeIds: [], nodeOrder: [] })
  expect(groupResponse.status).toBe(201)
  const { group } = await groupResponse.json<{ group: { id: string } }>()
  const planResponse = await adminApi(cookie, '/plan-definitions', { name: 'test plan', nodeGroupIds: [group.id], durationSeconds: 60 })
  expect(planResponse.status).toBe(201)
  const { plan } = await planResponse.json<{ plan: { id: string; name: string } }>()
  const assignment = { planId: plan.id, durationMode: 'inherit', startsAt: Date.now() - 1000 }
  const before = await counts()
  const web = await adminApi(cookie, `/users/${webUser}/plans`, assignment)
  expect(web.status).toBe(201)
  const args = { userId: mcpUser, key: crypto.randomUUID(), assignment }
  const mcp = await result(await call('user_plan_assign', args))
  expect(mcp.structuredContent).toMatchObject({ userId: mcpUser, planId: plan.id })
  expect(await result(await call('user_plan_assign', args))).toEqual(mcp)
  const { results: instances } = await db.prepare(`SELECT plan_id,status,starts_at,expires_at,source
    FROM user_plans WHERE user_id IN (?,?)`).bind(webUser, mcpUser).all()
  expect(instances).toEqual(Array.from({ length: 2 }, () => ({
    plan_id: plan.id, status: 'active', starts_at: assignment.startsAt, expires_at: assignment.startsAt + 60_000, source: 'admin',
  })))
  const resolver = new EntitlementResolver(db)
  for (const id of [webUser, mcpUser]) {
    const user = await readPlanUser(db, id)
    expect(user).not.toBeNull()
    const { effectivePlans } = await resolver.resolve(user!, null, assignment.startsAt + 1, undefined, true)
    expect(effectivePlans).toMatchObject([{ kind: 'plan', id: plan.name, expires_at: assignment.startsAt + 60_000 }])
    const token = await db.prepare("SELECT count(*) AS count FROM subscription_tokens WHERE user_id=? AND scope='package' AND revoked_at IS NULL")
      .bind(id).first('count')
    expect(token).toBe(1)
  }
  const { results: audits } = await db.prepare(`SELECT action,target_type,actor_user_id,
    json_extract(detail,'$.planId') AS plan, json_extract(detail,'$.source') AS source
    FROM audit_logs WHERE action='plan.instance.assign' ORDER BY source`).all()
  expect(audits).toEqual(['mcp', 'web'].map(source => ({
    action: 'plan.instance.assign', target_type: 'user_plan', actor_user_id: 'usr_1', plan: plan.id, source,
  })))
  expect(await counts()).toMatchObject({ audits: Number(before?.audits) + 2, plans: 2, assignments: 1, jobs: 0 })
})

it('discovers the registered catalog through the SDK and filters every write from read-only grants', async () => {
  const grantPermissions = async (permissions: string[]) => db.prepare('UPDATE mcp_grants SET permissions=?')
    .bind(JSON.stringify([...new Set(permissions)])).run()
  await grantPermissions(tools.map(tool => tool.permission))
  const client = new Client({ name: 'stage3-worker-test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(endpoint, {
    fetch: (input, init) => exports.default.fetch(new Request(input, init)),
    requestInit: { headers: { authorization: `Bearer ${access}` } },
  }))
  const listCatalog = async () => {
    const listed = []
    let cursor: string | undefined
    do {
      const page = await client.listTools({ cursor })
      listed.push(...page.tools)
      cursor = page.nextCursor
    } while (cursor)
    return listed
  }
  const descriptors = (entries: typeof tools) => entries.map(({ id, title, description, inputSchema, outputSchema }) => ({
    name: id, title, description, inputSchema, outputSchema,
  }))
  try {
    expect(await listCatalog()).toEqual(descriptors(tools))
    const readOnly = tools.filter(tool => tool.risk === 'read')
    await grantPermissions(readOnly.map(tool => tool.permission))
    expect(await listCatalog()).toEqual(descriptors(readOnly))
    for (const { id } of tools.filter(tool => tool.risk !== 'read')) {
      expect(await client.callTool({ name: id })).toMatchObject({
        isError: true, content: [{ text: expect.stringContaining('FORBIDDEN') }],
      })
    }
    await grantPermissions(readOnly.filter(tool => tool.id !== 'user_detail').map(tool => tool.permission))
    expect((await listCatalog()).map(tool => tool.name)).not.toContain('user_detail')
    await grantPermissions(readOnly.map(tool => tool.permission))
    expect((await listCatalog()).map(tool => tool.name)).toContain('user_detail')
  } finally {
    await client.close()
  }
})

it('preserves the web user detail envelope and limits scoped MCP detail to safe fields', async () => {
  const userId = await fixtureUser('detail-subject')
  const outsideId = await fixtureUser('detail-outside')
  const cookie = await login()
  const web = await adminApi(cookie, '/users/' + userId)
  expect(web.status).toBe(200)
  expect(await web.json()).toMatchObject({
    user: { id: userId, username: 'detail-subject', subscriptionCount: 0 },
    entitlement: expect.anything(),
    subscriptions: [],
    invitationRedemptions: [],
  })
  await db.prepare('UPDATE mcp_grants SET permissions=?,resource_scope=?')
    .bind(JSON.stringify(['users.detail']), JSON.stringify({ users: [userId] })).run()
  expect((await result(await call('user_detail', { userId }))).structuredContent).toEqual({
    user: { id: userId, username: 'detail-subject', role: 'user', enabled: true, subscriptionCount: 0 },
  })
  expect((await result(await call('user_detail', { userId: outsideId }))).content?.[0].text).toContain('OBJECT_NOT_FOUND')
})

it('preserves plan preview aliases and records one source-specific audit per execution', async () => {
  const cookie = await login()
  const input = { nodeGroupIds: [] }
  const expected = { nodeCount: 0, nodeGroups: [], emptyGroupIds: [] }
  for (const path of ['/plan-definitions/preview', '/plans/preview']) {
    const web = await adminApi(cookie, path, input)
    expect(web.status).toBe(200)
    expect(await web.json()).toEqual(expected)
  }
  await db.prepare('UPDATE mcp_grants SET permissions=?').bind(JSON.stringify(['plan_definitions.read'])).run()
  expect((await result(await call('plan_definitions_preview', input))).structuredContent).toEqual(expected)
  const { results } = await db.prepare(`SELECT json_extract(detail,'$.source') AS source, count(*) AS count
    FROM audit_logs WHERE action='plan_definitions_preview' GROUP BY source ORDER BY source`).all()
  expect(results).toEqual([{ source: 'mcp', count: 1 }, { source: 'web', count: 2 }])
})

it('enforces plan action permissions, user scope and the renewal version through MCP', async () => {
  const userId = await fixtureUser('renew-subject')
  const outsideId = await fixtureUser('renew-outside')
  const cookie = await login()
  const planResponse = await adminApi(cookie, '/plan-definitions', { name: 'Renew fixture', nodeGroupIds: [], durationSeconds: 86_400 })
  expect(planResponse.status).toBe(201)
  const { plan } = await planResponse.json<{ plan: { id: string } }>()
  const assignment = await adminApi(cookie, '/users/' + userId + '/plans', { planId: plan.id, durationMode: 'inherit' })
  expect(assignment.status).toBe(201)
  const { instance } = await assignment.json<{ instance: { id: string; version: number; expires_at: number } }>()
  const input = { id: instance.id, version: instance.version, durationSeconds: 60 }
  expect((await result(await call('user_plan_renew', input))).content?.[0].text).toContain('FORBIDDEN')

  const scope = async (id: string) => db.prepare('UPDATE mcp_grants SET permissions=?,resource_scope=?')
    .bind(JSON.stringify(['user_plans.renew', 'plan_definitions.detail']), JSON.stringify({ users: [id] })).run()
  await scope(outsideId)
  expect((await result(await call('user_plan_renew', input))).content?.[0].text).toContain('OBJECT_NOT_FOUND')
  expect((await result(await call('plan_definitions_detail', { planId: plan.id }))).content?.[0].text).toContain('FORBIDDEN')

  await scope(userId)
  expect((await result(await call('user_plan_renew', { id: instance.id, durationSeconds: 60 }))).content?.[0].text).toContain('VALIDATION_FAILED')
  expect((await result(await call('user_plan_renew', input))).structuredContent).toMatchObject({
    instance: { id: instance.id, expires_at: instance.expires_at + 60_000, version: instance.version + 1 },
  })
  expect((await result(await call('user_plan_renew', input))).content?.[0].text).toContain('VERSION_CONFLICT')
  expect((await db.prepare(`SELECT json_extract(detail,'$.source') AS source
    FROM audit_logs WHERE action='plan.instance.renew' AND target_id=?`).bind(instance.id).all()).results)
    .toEqual([{ source: 'mcp' }])
})

it('preserves user account web responses and records one source-specific audit', async () => {
  const userId = await fixtureUser('account-subject')
  const outsideId = await fixtureUser('account-outside')
  const cookie = await login()
  const userCookie = await login('account-subject', password)
  const web = (path: string, method = 'GET', body?: unknown) => exports.default.fetch(TEST_ORIGIN + '/api/admin' + path,
    withCookie(cookie, body === undefined && method === 'GET'
      ? { method }
      : jsonRequest(body ?? {}, { method, headers: { origin: TEST_ORIGIN } })))
  const errorCode = async (response: Response) => {
    const body = await response.json<{ error: { code: string, message: string } }>()
    return { status: response.status, code: body.error.code, message: body.error.message }
  }

  const listed = await web('/users/' + userId + '/permissions')
  expect(listed.status).toBe(200)
  const permissionsBody = await listed.json<{ user_id: string, version: number, permissions: Array<{ permission_key: string }> }>()
  expect(Object.keys(permissionsBody).sort()).toEqual(['permissions', 'user_id', 'version'])
  expect(permissionsBody).toMatchObject({ user_id: userId, version: 1 })
  expect(permissionsBody.permissions.map(row => row.permission_key)).toEqual([
    'share.create', 'knowledge.read', 'app.download', 'profile.change_username',
    'subscription.access', 'subscription.redeem', 'subscription.reset_token',
  ])
  const permissionKeys = permissionsBody.permissions.map(row => Object.keys(row).sort())
  expect(permissionKeys).toEqual(permissionsBody.permissions.map(() => ['default', 'effective', 'override', 'permission_key', 'source']))

  const invalidPermission = await web('/users/' + userId + '/permissions', 'PATCH', { version: 1, changes: { unknown: 'allow' } })
  expect(await errorCode(invalidPermission)).toEqual({ status: 400, code: 'VALIDATION_FAILED', message: '输入校验失败' })
  const permissionPatch = await web('/users/' + userId + '/permissions', 'PATCH', {
    version: 1, changes: { 'app.download': 'allow' },
  })
  expect(permissionPatch.status).toBe(200)
  const updatedPermissions = await permissionPatch.json()
  const reread = await web('/users/' + userId + '/permissions')
  expect(reread.status).toBe(200)
  expect(await reread.json()).toEqual(updatedPermissions)

  const profilePatch = await web('/users/' + userId, 'PATCH', { display_name: '对照用户' })
  expect(profilePatch.status).toBe(200)
  const profileBody = await profilePatch.json<{ user: Record<string, unknown> }>()
  expect(Object.keys(profileBody).sort()).toEqual(['user'])
  const detail = await web('/users/' + userId)
  expect(detail.status).toBe(200)
  const detailUser = (await detail.json<{ user: Record<string, unknown> }>()).user
  expect(profileBody.user).toEqual({
    id: detailUser.id, username: detailUser.username, role: detailUser.role, enabled: detailUser.enabled,
    deletedAt: detailUser.deletedAt ?? null, createdAt: detailUser.createdAt, updatedAt: detailUser.updatedAt,
    email: detailUser.email ?? null, emailVerifiedAt: detailUser.emailVerifiedAt ?? null,
    display_name: detailUser.display_name ?? null, last_login_at: detailUser.last_login_at ?? null,
    admin_note: detailUser.admin_note ?? null,
  })
  expect(profileBody.user).toMatchObject({ id: userId, username: 'account-subject', display_name: '对照用户', role: 'user', enabled: true })
  expect(profileBody.user).not.toHaveProperty('password')

  const disabled = await web('/users/' + userId, 'PATCH', { enabled: false })
  expect(disabled.status).toBe(200)
  expect(await disabled.json()).toMatchObject({ user: { id: userId, enabled: false } })
  expect((await exports.default.fetch(TEST_ORIGIN + '/api/account', withCookie(userCookie))).status).toBe(401)
  const enabled = await web('/users/' + userId, 'PATCH', { enabled: true })
  expect(enabled.status).toBe(200)
  expect(await enabled.json()).toMatchObject({ user: { id: userId, enabled: true } })

  const fresh = await login('account-subject', password)
  const deleted = await web('/users/' + userId, 'DELETE')
  expect(deleted.status).toBe(200)
  const deletedBody = await deleted.json<{ user: Record<string, unknown> }>()
  expect(Object.keys(deletedBody).sort()).toEqual(['user'])
  expect(Object.keys(deletedBody.user).sort()).toEqual(['createdAt', 'deletedAt', 'enabled', 'id', 'role', 'updatedAt', 'username'])
  expect(deletedBody.user).toMatchObject({ id: userId, deletedAt: expect.any(String), role: 'user' })
  expect((await exports.default.fetch(TEST_ORIGIN + '/api/account', withCookie(fresh))).status).toBe(401)
  expect(await errorCode(await web('/users/' + userId, 'DELETE'))).toMatchObject({ status: 409, code: 'USER_ALREADY_DELETED' })

  const restored = await web('/users/' + userId + '/restore', 'POST', {})
  expect(restored.status).toBe(200)
  const restoredBody = await restored.json<{ user: Record<string, unknown> }>()
  expect(Object.keys(restoredBody.user).sort()).toEqual(Object.keys(deletedBody.user).sort())
  expect(restoredBody.user.deletedAt).toBeNull()
  await login('account-subject', password)
  expect(await errorCode(await web('/users/' + userId + '/restore', 'POST', {}))).toMatchObject({ status: 409, code: 'USER_NOT_DELETED' })
  expect(await errorCode(await web('/users/' + userId, 'PATCH', {}))).toEqual({ status: 400, code: 'EMPTY_UPDATE', message: '没有可更新的字段' })
  expect(await errorCode(await web('/users/' + userId, 'PATCH', { email: 'invalid' }))).toMatchObject({ status: 422, code: 'VALIDATION_FAILED', message: '输入校验失败' })
  expect(await errorCode(await web('/users/usr_1', 'PATCH', { role: 'user' }))).toMatchObject({ status: 409, code: 'LAST_ADMIN' })

  expect((await result(await call('user_update', { userId, enabled: false }))).content?.[0].text).toContain('FORBIDDEN')
  expect(await db.prepare('SELECT enabled FROM users WHERE id=?').bind(userId).first('enabled')).toBe(1)

  const grantPermissions = (names: string[], scope: string[]) => db.prepare('UPDATE mcp_grants SET permissions=?,resource_scope=?')
    .bind(JSON.stringify(names), JSON.stringify({ users: scope })).run()
  await grantPermissions([
    'users.update', 'users.recycle', 'users.restore', 'users.permissions.read', 'users.permissions.update',
  ], [outsideId])
  expect((await result(await call('users_permissions_list', { userId }))).content?.[0].text).toContain('OBJECT_NOT_FOUND')
  expect((await result(await call('user_update', { userId, admin_note: '越权' }))).content?.[0].text).toContain('OBJECT_NOT_FOUND')
  expect(await db.prepare('SELECT admin_note FROM users WHERE id=?').bind(userId).first('admin_note')).toBeNull()

  await grantPermissions([
    'users.update', 'users.recycle', 'users.restore', 'users.permissions.read', 'users.permissions.update',
  ], [userId])
  expect((await result(await call('users_permissions_list', { userId }))).structuredContent).toEqual(updatedPermissions)
  const mcpPermissions = await result(await call('users_permissions_update', {
    userId, version: 2, changes: { 'knowledge.read': 'deny' },
  }))
  expect(mcpPermissions.structuredContent).toMatchObject({ user_id: userId, version: 3 })
  const afterMcpPermissions = await web('/users/' + userId + '/permissions')
  expect(await afterMcpPermissions.json()).toEqual(mcpPermissions.structuredContent)

  const mcpProfile = await result(await call('user_update', { userId, admin_note: '对照备注' }))
  expect(Object.keys((mcpProfile.structuredContent?.user ?? {}) as object).sort()).toEqual(Object.keys(profileBody.user).sort())
  expect(mcpProfile.structuredContent).toMatchObject({ user: { id: userId, admin_note: '对照备注', display_name: '对照用户' } })
  const mcpDeleted = await result(await call('user_recycle', { userId }))
  expect(Object.keys((mcpDeleted.structuredContent?.user ?? {}) as object).sort()).toEqual(Object.keys(deletedBody.user).sort())
  expect(mcpDeleted.structuredContent).toMatchObject({ user: { id: userId, deletedAt: expect.any(String) } })
  const mcpRestored = await result(await call('user_restore', { userId }))
  expect(mcpRestored.structuredContent).toMatchObject({ user: { id: userId, deletedAt: null } })
  await grantPermissions([
    'users.update', 'users.enabled.update', 'users.recycle', 'users.restore', 'users.permissions.read', 'users.permissions.update',
  ], [userId])
  expect((await result(await call('user_update_enabled', { userId: outsideId, enabled: false }))).content?.[0].text).toContain('OBJECT_NOT_FOUND')

  const audits = await db.prepare(`SELECT action, json_extract(detail,'$.source') AS source, count(*) AS count
    FROM audit_logs WHERE action IN (
      'users_permissions_list','patch.users.permissions','patch.users','delete.users','post.users.restore'
    ) GROUP BY action, source ORDER BY action, source`).all()
  expect(audits.results).toEqual([
    { action: 'delete.users', source: 'mcp', count: 1 },
    { action: 'delete.users', source: 'web', count: 1 },
    { action: 'patch.users', source: 'mcp', count: 1 },
    { action: 'patch.users', source: 'web', count: 3 },
    { action: 'patch.users.permissions', source: 'mcp', count: 1 },
    { action: 'patch.users.permissions', source: 'web', count: 1 },
    { action: 'post.users.restore', source: 'mcp', count: 1 },
    { action: 'post.users.restore', source: 'web', count: 1 },
    { action: 'users_permissions_list', source: 'mcp', count: 1 },
    { action: 'users_permissions_list', source: 'web', count: 3 },
  ])
})


it('requires a separate administrator approval for the exact maintenance change', async () => {
  for (const sql of [siteSettingsSql, planMcpSql, siteAssetsSql, maintenanceSql]) {
    await db.batch(splitSqlStatements(sql).map(statement => db.prepare(statement)))
  }
  const action = 'site_maintenance_update'
  const parameters = { version: 1, maintenanceEnabled: true, maintenanceMessage: '短时维护' }
  const actor = await login()
  const enabled = async () => (await db.prepare("SELECT maintenance_enabled AS enabled FROM site_settings WHERE id='default'")
    .first<{ enabled: number }>())?.enabled

  expect((await result(await call(action, parameters))).isError).toBe(true)
  await db.prepare('UPDATE mcp_grants SET permissions=? WHERE id=?')
    .bind(JSON.stringify([...permissions, 'site_settings.maintenance.write']), grant).run()
  expect((await result(await call(action, { ...parameters, confirmMaintenance: true }))).isError).toBe(true)
  const preview = (await result(await call(action, { ...parameters, dryRun: true }))).structuredContent!
  const approvalId = preview.approvalId as string
  expect(approvalId).toBeTruthy()
  expect(await enabled()).toBe(0)
  expect((await result(await call(action, { ...parameters, approvalId }))).isError).toBe(true)

  const path = `/system/agent/approvals/${approvalId}`
  const view = await adminApi(actor, path)
  expect(view.status).toBe(200)
  expect(await view.json()).toMatchObject({
    actionId: action, targetVersion: '1', parameters: { maintenanceEnabled: true, maintenanceMessage: parameters.maintenanceMessage },
  })
  expect((await adminApi(actor, path, {})).status).toBe(200)
  expect((await result(await call(action, { ...parameters, maintenanceMessage: '不同提示', approvalId }))).isError).toBe(true)
  expect(await enabled()).toBe(0)
  expect((await result(await call(action, { ...parameters, approvalId }))).structuredContent)
    .toMatchObject({ settings: { maintenanceEnabled: true, version: 2 } })
  expect(await enabled()).toBe(1)
  expect((await result(await call(action, { ...parameters, approvalId }))).isError).toBe(true)
  expect(await db.prepare("SELECT detail FROM audit_logs WHERE action='site.settings.update'").first())
    .toMatchObject({ detail: expect.stringContaining('"source":"mcp"') })
})
it('purges a recycled user immediately from the web entry and through approval from MCP', async () => {
  const cookie = await login()
  const deleteUser = (id: string) => exports.default.fetch(TEST_ORIGIN + '/api/admin/users/' + id,
    withCookie(cookie, { method: 'DELETE', headers: { origin: TEST_ORIGIN } }))
  const webUser = await fixtureUser('purge-web')
  expect((await deleteUser(webUser)).status).toBe(200)
  const web = await exports.default.fetch(TEST_ORIGIN + '/api/admin/users/' + webUser + '/purge',
    withCookie(cookie, jsonRequest({}, { method: 'POST', headers: { origin: TEST_ORIGIN } })))
  expect(web.status).toBe(200)
  expect(await web.json()).toEqual({ purged: true, userId: webUser })
  expect(await db.prepare('SELECT 1 FROM users WHERE id=?').bind(webUser).first()).toBeNull()

  const mcpUser = await fixtureUser('purge-mcp')
  expect((await deleteUser(mcpUser)).status).toBe(200)
  const preview = await result(await call('user_purge', { userId: mcpUser }))
  expect(preview.structuredContent).toMatchObject({ state: 'approval_required', userId: mcpUser })
  const approvalId = String(preview.structuredContent?.approvalId)
  expect(await db.prepare('SELECT 1 FROM users WHERE id=?').bind(mcpUser).first()).not.toBeNull()
  const approvalPath = TEST_ORIGIN + '/api/admin/system/agent/approvals/' + approvalId
  expect((await exports.default.fetch(approvalPath, withCookie(cookie))).status).toBe(200)
  expect((await exports.default.fetch(approvalPath,
    withCookie(cookie, jsonRequest({}, { method: 'POST', headers: { origin: TEST_ORIGIN } })))).status).toBe(200)
  const queued = await result(await call('user_purge', { userId: mcpUser, approvalId }))
  expect(queued.structuredContent).toEqual({ state: 'queued', approvalId, userId: mcpUser })
  expect(await db.prepare('SELECT 1 FROM users WHERE id=?').bind(mcpUser).first()).toBeNull()
  expect((await result(await call('user_purge', { userId: mcpUser, approvalId }))).content?.[0].text)
    .toContain('OBJECT_NOT_FOUND')

  const audit = await db.prepare(`SELECT json_extract(detail,'$.source') AS source
    FROM audit_logs WHERE action='user.purge' AND target_id=?`).bind(mcpUser).all()
  expect(audit.results).toEqual([{ source: 'mcp' }])
})
