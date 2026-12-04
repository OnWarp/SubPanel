import { env, exports } from 'cloudflare:workers'
import { app } from '../../../worker/app'
import { beforeEach, expect, it } from 'vitest'
import migration from '../../../migrations/0050_mcp_admin.sql?raw'
import tasks from '../../../migrations/0052_plan_mcp_tasks.sql?raw'
import { toBase64Url } from '../../../worker/platform/crypto'
import { tokenDigest } from '../../../worker/mcp/oauth'
import { installActivitySchema, splitSqlStatements } from './d1'
import { createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

const db = env.DB
const origin = 'http://127.0.0.1:49158'
const endpoint = new URL('/mcp', origin)
const grant = 'stage3-plan'
const access = 'c'.repeat(64)
const password = 'a synthetic test password'
const permissions = [
  'plan_definitions.create', 'plan_definitions.delete', 'plan_definitions.duplicate',
  'user_plans.batch_revoke', 'user_plans.batch_revoke.read', 'user_plans.batch_revoke.cancel',
  'user_plans.reset_token', 'redeem_codes.create',
]

const run = (sql: string) => db.batch(splitSqlStatements(sql).map(statement => db.prepare(statement)))
const adminApi = (cookie: string, path: string, body?: unknown, method = 'POST') => exports.default.fetch(TEST_ORIGIN + '/api/admin' + path,
  withCookie(cookie, body === undefined && method === 'GET'
    ? { method, headers: { origin: TEST_ORIGIN } }
    : jsonRequest(body ?? {}, { method, headers: { origin: TEST_ORIGIN } })))
const rpc = (method: string, params = {}) => exports.default.fetch(endpoint, {
  method: 'POST',
  headers: { authorization: `Bearer ${access}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
})
const call = (name: string, args: Record<string, unknown> = {}) => rpc('tools/call', { name, arguments: args })

async function tool(name: string, args: Record<string, unknown> = {}) {
  const response = await call(name, args)
  expect(response.status).toBe(200)
  const body = await response.json<{ result: { structuredContent?: Record<string, unknown>; isError?: boolean; content?: { text: string }[] } }>()
  return body.result
}

beforeEach(async () => {
  await setupContractedPlansAdmin()
  await installActivitySchema(db)
  await run(migration)
  await run(tasks)
  await db.prepare("INSERT INTO system_settings(key,value,updated_at) VALUES ('mcp_enabled','true',?)")
    .bind(new Date().toISOString()).run()
  const expiry = Date.now() + 300_000
  await db.prepare(`INSERT INTO mcp_grants (id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
    SELECT ?, id, session_version, 'subpanel-sdk-local', ?, ?, '{"users":"all"}', ?, ? FROM users WHERE id='usr_1'`)
    .bind(grant, endpoint.href, JSON.stringify(permissions), expiry, Date.now()).run()
  await db.prepare('INSERT INTO mcp_tokens(digest,grant_id,kind,expires_at) VALUES (?,?,?,?)')
    .bind(await tokenDigest(access), grant, 'access', expiry).run()
})

async function createPlan(cookie: string, name: string) {
  const response = await adminApi(cookie, '/plan-definitions', { name, nodeGroupIds: [], durationSeconds: 86_400 })
  expect(response.status).toBe(201)
  const body = await response.json<{ plan: { id: string; version: number; name: string } }>()
  const detail = await adminApi(cookie, '/plan-definitions/' + body.plan.id, undefined, 'GET')
  expect(detail.status).toBe(200)
  expect(await detail.json()).toEqual(body)
  return body.plan
}

it('preserves plan create responses and replays the same MCP retry key', async () => {
  const cookie = await login()
  const web = await createPlan(cookie, '网页套餐')
  const webAudits = await db.prepare(`SELECT json_extract(detail,'$.source') AS source FROM audit_logs
    WHERE action='plan.definition.create' AND target_id=?`).bind(web.id).all()
  expect(webAudits.results).toEqual([{ source: 'web' }])

  const key = crypto.randomUUID()
  const input = { name: '委托套餐', nodeGroupIds: [], durationSeconds: 86_400, description: '', enabled: true, remark: null, key }
  const first = await tool('plan_definitions_create', input)
  const planId = (first.structuredContent?.plan as { id: string }).id
  expect(await tool('plan_definitions_create', input)).toEqual(first)
  const conflict = await tool('plan_definitions_create', { ...input, name: '另一套餐' })
  expect(conflict.content?.[0].text).toContain('IDEMPOTENCY_CONFLICT')
  expect(await db.prepare('SELECT count(*) AS count FROM plan_definitions WHERE name=?').bind('委托套餐').first('count')).toBe(1)
  const mcpAudits = await db.prepare(`SELECT json_extract(detail,'$.source') AS source FROM audit_logs
    WHERE action='plan.definition.create' AND target_id=?`).bind(planId).all()
  expect(mcpAudits.results).toEqual([{ source: 'mcp' }])
})

it('requires a panel approval for permanent delete and rejects a self-reported confirmation', async () => {
  const cookie = await login()
  const plan = await createPlan(cookie, '待永久删除')
  const kept = await createPlan(cookie, '版本变化')
  expect((await adminApi(cookie, `/plan-definitions/${plan.id}/permanent`, { version: plan.version }, 'DELETE')).status).toBe(204)
  expect(await db.prepare('SELECT 1 FROM plan_definitions WHERE id=?').bind(plan.id).first()).toBeNull()

  const rejected = await tool('plan_definitions_delete_permanent', { planId: kept.id, version: kept.version, confirmed: true })
  expect(rejected.content?.[0].text).toContain('VALIDATION_FAILED')
  expect(await db.prepare('SELECT version FROM plan_definitions WHERE id=?').bind(kept.id).first('version')).toBe(kept.version)

  const preview = await tool('plan_definitions_delete_permanent', { planId: kept.id, version: kept.version })
  const approvalId = String(preview.structuredContent?.approvalId)
  expect(preview.structuredContent).toMatchObject({ state: 'approval_required', planId: kept.id, approvalUrl: expect.stringContaining('approval=' + approvalId) })
  expect(await db.prepare('SELECT 1 FROM plan_definitions WHERE id=?').bind(kept.id).first()).not.toBeNull()
  await db.prepare('UPDATE plan_definitions SET version=version+1 WHERE id=?').bind(kept.id).run()
  const stale = await adminApi(cookie, '/system/agent/approvals/' + approvalId)
  expect(stale.status).toBe(409)
  expect(await stale.json()).toMatchObject({ error: { code: 'VERSION_CONFLICT' } })

  const current = await tool('plan_definitions_delete_permanent', { planId: kept.id })
  const freshId = String(current.structuredContent?.approvalId)
  const view = await adminApi(cookie, '/system/agent/approvals/' + freshId, undefined, 'GET')
  expect(view.status).toBe(200)
  expect(await view.json()).toMatchObject({ actionId: 'plan_definitions_delete_permanent', planId: kept.id, planName: '版本变化' })
  expect((await adminApi(cookie, '/system/agent/approvals/' + freshId)).status).toBe(200)
  expect((await adminApi(cookie, '/system/agent/approvals/' + freshId)).status).toBe(409)
  const removed = await tool('plan_definitions_delete_permanent', { planId: kept.id, approvalId: freshId })
  expect(removed.structuredContent).toMatchObject({ state: 'deleted', planId: kept.id })
  expect(await db.prepare('SELECT 1 FROM plan_definitions WHERE id=?').bind(kept.id).first()).toBeNull()
  const again = await tool('plan_definitions_delete_permanent', { planId: kept.id, approvalId: freshId })
  expect(again.content?.[0].text).toContain('OBJECT_NOT_FOUND')
})

it('queues batch revoke from the panel and from a confirmed approval', async () => {
  const cookie = await login()
  const userId = (await (await createFixtureAccount('revoke-member', password)).json<{ user: { id: string } }>()).user.id
  const plan = await createPlan(cookie, '批量撤销套餐')
  const assigned = await adminApi(cookie, '/users/' + userId + '/plans', { planId: plan.id, durationMode: 'permanent' })
  expect(assigned.status).toBe(201)
  const { instance } = await assigned.json<{ instance: { id: string; version: number } }>()

  const rejected = await tool('user_plans_batch_revoke', { instanceIds: [instance.id], confirmed: true })
  expect(rejected.content?.[0].text).toContain('VALIDATION_FAILED')
  const preview = await tool('user_plans_batch_revoke', { instanceIds: [instance.id] })
  expect(preview.structuredContent).toMatchObject({ state: 'approval_required', count: 1, impact: '撤销实例、订阅凭据和共享成员访问' })
  expect(await db.prepare('SELECT count(*) AS count FROM mcp_plan_tasks').first('count')).toBe(0)
  await db.prepare('UPDATE user_plans SET version=version+1 WHERE id=?').bind(instance.id).run()
  expect((await adminApi(cookie, '/system/agent/approvals/' + String(preview.structuredContent?.approvalId))).status).toBe(409)

  const fresh = await tool('user_plans_batch_revoke', { instanceIds: [instance.id] })
  const approvalId = String(fresh.structuredContent?.approvalId)
  expect((await adminApi(cookie, '/system/agent/approvals/' + approvalId)).status).toBe(200)
  const queued = await tool('user_plans_batch_revoke', { instanceIds: [instance.id], approvalId })
  expect(queued.structuredContent).toMatchObject({ state: 'queued', count: 1 })
  const taskId = String(queued.structuredContent?.taskId)
  const detail = await tool('user_plans_batch_revoke_detail', { taskId })
  expect(detail.structuredContent).toMatchObject({ taskId, state: 'queued' })
  const cancelled = await tool('user_plans_batch_revoke_cancel', { taskId })
  expect(cancelled.structuredContent).toMatchObject({ taskId })
  const taskAudits = await db.prepare(`SELECT action, json_extract(detail,'$.source') AS source FROM audit_logs
    WHERE target_id=? AND action='plan.instance.batch_revoke'`).bind(taskId).all()
  expect(taskAudits.results).toEqual([{ action: 'plan.instance.batch_revoke', source: 'mcp' }])

  const otherPlan = await createPlan(cookie, '网页批量撤销')
  const second = await adminApi(cookie, '/users/' + userId + '/plans', { planId: otherPlan.id, durationMode: 'permanent' })
  expect(second.status).toBe(201)
  const { instance: other } = await second.json<{ instance: { id: string } }>()
  const web = await adminApi(cookie, '/user-plans/batch-revoke', { instanceIds: [other.id] })
  expect(web.status).toBe(202)
  const body = await web.json<{ taskId: string; state: string; count: number }>()
  expect(body).toEqual({ taskId: expect.any(String), state: 'queued', count: 1 })
  expect(JSON.stringify(body)).not.toContain('approval')
})

it('returns subscription credentials to the panel and a masked projection to MCP', async () => {
  const cookie = await login()
  const userId = (await (await createFixtureAccount('link-member', password)).json<{ user: { id: string } }>()).user.id
  const plan = await createPlan(cookie, '链接套餐')
  const assigned = await adminApi(cookie, '/users/' + userId + '/plans', { planId: plan.id, durationMode: 'permanent' })
  const { instance } = await assigned.json<{ instance: { id: string } }>()
  const web = await adminApi(cookie, '/user-plans/' + instance.id + '/reset-token', {})
  expect(web.status).toBe(200)
  const revealed = await web.json<{ token: string; subscriptionUrl: string | null }>()
  expect(revealed.token).toEqual(expect.any(String))
  const mcp = await tool('user_plans_reset_token', { instanceId: instance.id })
  expect(mcp.structuredContent).toMatchObject({ userId, instanceId: instance.id, mode: 'reset', rotated: true })
  expect(JSON.stringify(mcp)).not.toContain(revealed.token)
  const sources = await db.prepare(`SELECT json_extract(detail,'$.source') AS source FROM audit_logs
    WHERE action='plan.token.reset' AND target_id=? ORDER BY source`).bind(instance.id).all()
  expect(sources.results).toEqual([{ source: 'mcp' }, { source: 'web' }])
})

it('keeps redeem codes out of the tool result and reveals them once', async () => {
  const cookie = await login()
  const plan = await createPlan(cookie, '兑换套餐')
  const bindings = {
    ...env,
    P5_REDEMPTION_FINGERPRINT_KEY: toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
    REDEMPTION_HMAC_KEYS: JSON.stringify({ active: 'v1', keys: { v1: toBase64Url(crypto.getRandomValues(new Uint8Array(32))) } }),
  }
  const web = await app.fetch(new Request(TEST_ORIGIN + '/api/admin/redeem-codes', jsonRequest({ planId: plan.id }, withCookie(cookie))), bindings)
  expect(web.status).toBe(201)
  const created = await web.json<{ batchId: string; codes: { code: string; tail: string }[] }>()
  expect(created.codes[0].code).toEqual(expect.any(String))
  const key = crypto.randomUUID()
  const mcpRequest = (args: Record<string, unknown>) => app.fetch(new Request(endpoint, {
    method: 'POST',
    headers: { authorization: `Bearer ${access}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'redeem_codes_create', arguments: args } }),
  }), bindings)
  const firstResponse = await mcpRequest({ planId: plan.id, key })
  expect(firstResponse.status).toBe(200)
  const first = await firstResponse.json<{ result: { structuredContent?: { tails: string[]; deliveryId: string; deliveryUrl: string }; content?: { text: string }[] } }>()
  expect(first.result.structuredContent?.tails).toHaveLength(1)
  expect(JSON.stringify(first.result)).not.toContain(created.codes[0].code)
  expect(first.result.structuredContent?.deliveryUrl).toContain('delivery=')
  const replay = await (await mcpRequest({ planId: plan.id, key })).json<{ result: { structuredContent?: { deliveryId: string } } }>()
  expect(replay.result.structuredContent?.deliveryId).toBe(first.result.structuredContent?.deliveryId)
  const deliveryId = first.result.structuredContent!.deliveryId
  const reveal = await app.fetch(new Request(TEST_ORIGIN + '/api/admin/plan-deliveries/' + deliveryId, withCookie(cookie)), bindings)
  expect(reveal.status).toBe(200)
  const payload = await reveal.json<{ codes: { code: string }[] }>()
  expect(payload.codes[0].code).toEqual(expect.any(String))
  expect(JSON.stringify(first.result)).not.toContain(payload.codes[0].code)
  const repeat = await app.fetch(new Request(TEST_ORIGIN + '/api/admin/plan-deliveries/' + deliveryId, withCookie(cookie)), bindings)
  expect(repeat.status).toBe(409)
  const audit = await db.prepare("SELECT detail FROM audit_logs WHERE action='plan.redeem_code.create'").all<{ detail: string }>()
  expect(audit.results.some(row => row.detail.includes(payload.codes[0].code))).toBe(false)
})
