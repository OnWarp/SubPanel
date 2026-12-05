import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import migration from '../../../migrations/0050_mcp_admin.sql?raw'
import tasks from '../../../migrations/0052_plan_mcp_tasks.sql?raw'
import { sdkLoopbackClient } from '../../../worker/mcp/clients'
import { tokenDigest } from '../../../worker/mcp/oauth'
import { installActivitySchema, splitSqlStatements } from './d1'
import { createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

const db = env.DB
const origin = 'http://127.0.0.1:49158'
const endpoint = new URL('/mcp', origin)
const grant = 'stage3-r2-accept'
const access = 'd'.repeat(64)
const password = 'a synthetic test password'

const run = (sql: string) => db.batch(splitSqlStatements(sql).map(statement => db.prepare(statement)))
const adminApi = (cookie: string, path: string, body?: unknown, method = 'POST') => exports.default.fetch(TEST_ORIGIN + '/api/admin' + path,
  withCookie(cookie, body === undefined && method === 'GET'
    ? { method }
    : jsonRequest(body ?? {}, { method })))
const mcpStatus = () => exports.default.fetch(endpoint, {
  method: 'POST',
  headers: {
    authorization: `Bearer ${access}`,
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
  },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
})

beforeEach(async () => {
  await setupContractedPlansAdmin()
  await installActivitySchema(db)
  await run(migration)
  await run(tasks)
  await db.prepare("INSERT INTO system_settings(key,value,updated_at) VALUES ('mcp_enabled','true',?)")
    .bind(new Date().toISOString()).run()
  const expiry = Date.now() + 300_000
  await db.prepare(`INSERT INTO mcp_grants (id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
    SELECT ?, id, session_version, ?, ?, ?, '{"users":"all"}', ?, ? FROM users WHERE id='usr_1'`)
    .bind(grant, sdkLoopbackClient.id, endpoint.href, JSON.stringify(['user_plans.batch_revoke']), expiry, Date.now()).run()
  await db.prepare('INSERT INTO mcp_tokens(digest,grant_id,kind,expires_at) VALUES (?,?,?,?)')
    .bind(await tokenDigest(access), grant, 'access', expiry).run()
})

async function panelStillManages(cookie: string) {
  const users = await adminApi(cookie, '/users?page=1&pageSize=20', undefined, 'GET')
  expect(users.status).toBe(200)
  expect(await users.json()).toMatchObject({ users: expect.any(Array), total: expect.any(Number) })
  const overview = await adminApi(cookie, '/overview', undefined, 'GET')
  expect(overview.status).toBe(200)
  expect(await overview.json()).toMatchObject({ generatedAt: expect.any(String) })
}

it('keeps panel management after install, upgrade, service shutdown and connection revoke', async () => {
  expect(sdkLoopbackClient).toMatchObject({
    id: 'subpanel-sdk-local',
    redirectUris: ['http://127.0.0.1:49157/callback'],
  })
  const cookie = await login()
  await panelStillManages(cookie)
  const listed = await adminApi(cookie, '/system/agent', undefined, 'GET')
  expect(listed.status).toBe(200)
  expect(await listed.json()).toMatchObject({
    enabled: true,
    address: null,
    connections: [{ id: grant, client: 'MCP SDK 本地测试', status: 'active' }],
  })
  expect((await mcpStatus()).status).toBe(200)

  const disabled = await adminApi(cookie, '/system/agent', { enabled: false }, 'PUT')
  expect(disabled.status).toBe(200)
  expect(await disabled.json()).toEqual({ enabled: false })
  expect((await mcpStatus()).status).toBe(401)
  await panelStillManages(cookie)

  const enabled = await exports.default.fetch(origin + '/api/admin/system/agent', withCookie(cookie,
    jsonRequest({ enabled: true }, { method: 'PUT', headers: { origin } })))
  expect(enabled.status).toBe(200)
  expect(await enabled.json()).toEqual({ enabled: true })
  expect((await mcpStatus()).status).toBe(200)

  const revoked = await adminApi(cookie, '/system/agent/' + grant, { action: 'revoke' }, 'PATCH')
  expect(revoked.status).toBe(200)
  expect(await revoked.json()).toEqual({ ok: true })
  expect((await mcpStatus()).status).toBe(401)
  await panelStillManages(cookie)
  const after = await adminApi(cookie, '/system/agent', undefined, 'GET')
  expect(await after.json()).toMatchObject({
    enabled: true,
    connections: [{ id: grant, status: 'revoked' }],
  })
})

it('runs batch revoke preview, panel approval and execute through the MCP SDK', async () => {
  const cookie = await login()
  const userId = (await (await createFixtureAccount('sdk-revoke', password)).json<{ user: { id: string } }>()).user.id
  const created = await adminApi(cookie, '/plan-definitions', { name: 'SDK 批量撤销', nodeGroupIds: [], durationSeconds: 86_400 })
  expect(created.status).toBe(201)
  const { plan } = await created.json<{ plan: { id: string } }>()
  const assigned = await adminApi(cookie, '/users/' + userId + '/plans', { planId: plan.id, durationMode: 'permanent' })
  expect(assigned.status).toBe(201)
  const { instance } = await assigned.json<{ instance: { id: string } }>()

  const client = new Client({ name: sdkLoopbackClient.id, version: '1' })
  await client.connect(new StreamableHTTPClientTransport(endpoint, {
    fetch: (input, init) => exports.default.fetch(new Request(input, init)),
    requestInit: { headers: { authorization: `Bearer ${access}` } },
  }))
  try {
    const rejected = await client.callTool({ name: 'user_plans_batch_revoke', arguments: { instanceIds: [instance.id], confirmed: true } })
    expect(rejected).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('VALIDATION_FAILED') }] })
    const preview = await client.callTool({ name: 'user_plans_batch_revoke', arguments: { instanceIds: [instance.id] } })
    const approvalId = String(preview.structuredContent?.approvalId)
    expect(preview.structuredContent).toMatchObject({
      state: 'approval_required',
      count: 1,
      approvalUrl: expect.stringContaining('approval=' + approvalId),
    })
    expect(await db.prepare('SELECT count(*) AS count FROM mcp_plan_tasks').first('count')).toBe(0)
    await db.prepare('UPDATE user_plans SET version=version+1 WHERE id=?').bind(instance.id).run()
    expect((await adminApi(cookie, '/system/agent/approvals/' + approvalId)).status).toBe(409)

    const fresh = await client.callTool({ name: 'user_plans_batch_revoke', arguments: { instanceIds: [instance.id] } })
    const freshId = String(fresh.structuredContent?.approvalId)
    expect((await adminApi(cookie, '/system/agent/approvals/' + freshId)).status).toBe(200)
    const queued = await client.callTool({
      name: 'user_plans_batch_revoke',
      arguments: { instanceIds: [instance.id], approvalId: freshId },
    })
    expect(queued.structuredContent).toMatchObject({ state: 'queued', count: 1, taskId: expect.any(String) })
    const replay = await client.callTool({
      name: 'user_plans_batch_revoke',
      arguments: { instanceIds: [instance.id], approvalId: freshId },
    })
    expect(replay).toMatchObject({ isError: true })
    expect(await db.prepare('SELECT count(*) AS count FROM mcp_plan_tasks').first('count')).toBe(1)
    const audits = await db.prepare(`SELECT json_extract(detail,'$.source') AS source FROM audit_logs
      WHERE action='plan.instance.batch_revoke'`).all()
    expect(audits.results).toEqual([{ source: 'mcp' }])
  } finally {
    await client.close()
  }
})
