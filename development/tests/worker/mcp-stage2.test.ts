import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import migration from '../../../migrations/0050_mcp_admin.sql?raw'
import { EntitlementResolver, readPlanUser } from '../../../worker/plans/entitlements'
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
