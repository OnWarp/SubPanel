import { env, exports } from 'cloudflare:workers'
import { app } from '../../../worker/app'
import { beforeEach, expect, it } from 'vitest'
import migration from '../../../migrations/0050_mcp_admin.sql?raw'
import tasks from '../../../migrations/0052_plan_mcp_tasks.sql?raw'
import { toBase64Url } from '../../../worker/platform/crypto'
import { tokenDigest } from '../../../worker/mcp/oauth'
import { runMcpCleanup } from '../../../worker/mcp/cleanup'
import { queueBatchRevoke } from '../../../worker/plans/batch-revoke'
import { submitAssignment } from '../../../worker/plans/assignments'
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
  'plan_definitions.update', 'plan_definitions.archive',
  'plan_templates.create', 'plan_templates.copy', 'plan_templates.update', 'plan_templates.delete',
  'user_plans.batch_revoke', 'user_plans.batch_revoke.read', 'user_plans.batch_revoke.cancel',
  'user_plans.update', 'user_plans.renew', 'user_plans.pause', 'user_plans.resume', 'user_plans.revoke',
  'user_plans.reset_token', 'redeem_codes.create',
  'user_plans.subscription_link', 'users.aggregate_subscription_link', 'users.reset_aggregate_token', 'users.subscription.reset_token',
  'redeem_codes.update', 'redeem_codes.delete', 'redeem_code_batches.disable',
  'users.template_bindings.private_template', 'users.template_bindings.update',
  'users.template_bindings.replace', 'users.template_bindings.delete',
  'plan_assignments.create', 'plan_assignments.cancel',
  'user_plans.members.remove',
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

async function definitionAudits(id: string) {
  const rows = await db.prepare(`SELECT action,json_extract(detail,'$.source') AS source
    FROM audit_logs WHERE target_id=? ORDER BY rowid`).bind(id).all()
  return rows.results
}

it('edits, duplicates and archives plan definitions through both entries', async () => {
  const cookie = await login()
  for (const [source, root] of [['web', '/plan-definitions'], ['web', '/plans'], ['mcp', '/plan-definitions']]) {
    const plan = await createPlan(cookie, `${source} ${root} definition`)
    const path = `${root}/${plan.id}`
    const patch = { version: plan.version, description: 'Edited definition' }
    const patched = source === 'web' ? await adminApi(cookie, path, patch, 'PATCH') : null
    if (patched) expect(patched.status).toBe(200)
    const updated = patched ? await patched.json() : (await tool('plan_definitions_update', { planId: plan.id, ...patch })).structuredContent
    expect(updated).toMatchObject({ plan: { id: plan.id, version: plan.version + 1, description: patch.description } })
    expect(updated).toEqual(await (await adminApi(cookie, path, undefined, 'GET')).json())

    const copied = source === 'web' ? await adminApi(cookie, `${path}/duplicate`, {}) : null
    if (copied) expect(copied.status).toBe(201)
    const copyResult = copied ? await copied.json() : (await tool('plan_definitions_duplicate', { planId: plan.id, key: crypto.randomUUID() })).structuredContent
    const copy = copyResult as { plan: { id: string } }
    expect(copy).toMatchObject({ plan: { id: expect.any(String), version: 1, name: plan.name, description: patch.description } })
    expect(copy.plan.id).not.toBe(plan.id)
    expect(copy).toEqual(await (await adminApi(cookie, `/plan-definitions/${copy.plan.id}`, undefined, 'GET')).json())

    if (source === 'web') {
      const archived = await adminApi(cookie, path, { version: plan.version + 1 }, 'DELETE')
      expect(archived.status).toBe(204)
      expect(await archived.text()).toBe('')
    } else {
      expect((await tool('plan_definitions_archive', { planId: plan.id, version: plan.version + 1 })).structuredContent)
        .toEqual({ planId: plan.id, status: 'archived' })
    }
    expect(await db.prepare('SELECT archived_at FROM plan_definitions WHERE id=?').bind(plan.id).first('archived_at')).toEqual(expect.any(String))
    expect(await definitionAudits(plan.id)).toEqual([
      { action: 'plan.definition.create', source: 'web' },
      { action: 'plan.definition.update', source },
      { action: 'plan.definition.archive', source },
    ])
    expect(await definitionAudits(copy.plan.id)).toEqual([{ action: 'plan.definition.duplicate', source }])
  }
})

it('preserves template create, update, copy and archive responses and audit sources', async () => {
  const cookie = await login()
  const root = '/plan-templates'
  const grouped = await adminApi(cookie, '/catalog/groups', {
    name: 'Template group', sourceIds: [], includedNodeIds: [], excludedNodeIds: [], nodeOrder: [],
  })
  expect(grouped.status).toBe(201)
  const { group } = await grouped.json<{ group: { id: string } }>()
  const config = {
    duration: { value: 1, unit: 'month' }, quotaBytes: null, resetPolicy: 'none',
    limits: { speedLimitMbps: 0 }, groupIds: [group.id], nodeIds: [],
  }
  type Template = { id: string; revision: number }
  for (const source of ['web', 'mcp']) {
    async function mutate(path: string, method: string, status: number, body: Record<string, unknown>,
      action: string, args: Record<string, unknown>) {
      let result: { template: Template }
      if (source === 'web') {
        const response = await adminApi(cookie, path, body, method)
        expect(response.status).toBe(status)
        result = await response.json()
      } else {
        result = (await tool(action, args)).structuredContent as typeof result
      }
      expect(result).toEqual(await (await adminApi(cookie, `${root}/${result.template.id}`, undefined, 'GET')).json())
      return result.template
    }
    const input = { name: `${source} template`, description: 'Initial', allowRedemption: true, config }
    const initial = await mutate(root, 'POST', 201, input, 'plan_templates_create', { ...input, key: crypto.randomUUID() })
    expect(initial).toMatchObject({ name: input.name, revision: 1, status: 'enabled', currentVersion: { config } })
    const path = `${root}/${initial.id}`
    const patch = { expectedRevision: initial.revision, description: 'Edited' }
    const updated = await mutate(path, 'PATCH', 200, patch, 'plan_templates_update', { ...patch, templateId: initial.id })
    expect(updated).toMatchObject({ id: initial.id, description: patch.description, revision: 2 })
    const copy = await mutate(`${path}/copy`, 'POST', 201, {}, 'plan_templates_copy', { templateId: initial.id, key: crypto.randomUUID() })
    expect(copy).toMatchObject({ name: `${input.name} 副本`, description: patch.description, revision: 1, status: 'disabled', currentVersion: { config } })
    expect(copy.id).not.toBe(initial.id)
    const archive = { expectedRevision: updated.revision }
    const archived = await mutate(path, 'DELETE', 200, archive, 'plan_templates_delete', { ...archive, templateId: initial.id })
    expect(archived).toMatchObject({ id: initial.id, status: 'archived', revision: 3 })
    expect(await definitionAudits(initial.id)).toEqual([
      { action: 'plan.definition.create', source },
      { action: 'plan.definition.update', source },
      { action: 'plan.definition.update', source },
    ])
    expect(await definitionAudits(copy.id)).toEqual([{ action: 'plan.definition.create', source }])
  }
})

it('creates and manages private template bindings through both entries', async () => {
  const cookie = await login()
  await db.prepare(`INSERT INTO system_settings(key,value,updated_at)
    VALUES ('unified_subscription_ready','true',?) ON CONFLICT(key) DO UPDATE SET value='true'`)
    .bind(new Date().toISOString()).run()
  const groupResponse = await adminApi(cookie, '/catalog/groups', {
    name: 'Private binding group', sourceIds: [], includedNodeIds: [], excludedNodeIds: [], nodeOrder: [],
  })
  expect(groupResponse.status).toBe(201)
  const { group } = await groupResponse.json<{ group: { id: string } }>()
  const config = {
    duration: { value: 30, unit: 'day' }, quotaBytes: null, resetPolicy: 'none',
    limits: { speedLimitMbps: 0 }, groupIds: [group.id], nodeIds: [],
  }
  for (const source of ['web', 'mcp']) {
    const account = await createFixtureAccount(`binding-${source}`, password)
    expect(account.status).toBe(201)
    const { user: { id: userId } } = await account.json<{ user: { id: string } }>()
    const path = `/users/${userId}/template-bindings`
    async function mutate(name: string, suffix: string, status: number, method: string, webArgs: object, mcpArgs: object) {
      if (source === 'web') {
        const response = await adminApi(cookie, path + suffix, webArgs, method)
        expect(response.status).toBe(status)
        return response.json<Record<string, unknown>>()
      }
      const result = await tool(name, { userId, ...mcpArgs })
      expect(result.isError).not.toBe(true)
      return result.structuredContent
    }

    async function privateTemplate(name: string) {
      const input = { name, description: '', allowRedemption: false, config }
      const created = await mutate('users_template_bindings_private_template', '/private-template', 201, 'POST', input,
        { ...input, key: crypto.randomUUID() })
      const template = created?.template as { id: string }
      expect(template).toMatchObject({ id: expect.any(String), ownerUserId: userId, allowRedemption: false, name })
      expect(await definitionAudits(template.id)).toEqual([{ action: 'plan.definition.create', source }])
      return template.id
    }

    const previous = await privateTemplate(`Previous ${source}`)
    const replacement = await privateTemplate(`Replacement ${source}`)
    const assign = { mode: 'assign', requestId: crypto.randomUUID(), expectedRevision: 0, expiry: { type: 'permanent' } }
    const assigned = await mutate('users_template_bindings_update', '/' + previous, 200, 'PUT', assign,
      { templateId: previous, operation: assign })
    expect(assigned).toMatchObject({ revision: expect.any(Number), changes: expect.any(Array) })
    const replace = { ...assign, mode: 'replace', requestId: crypto.randomUUID(), expectedRevision: assigned!.revision,
      oldTemplateId: previous, newTemplateId: replacement }
    const replaced = await mutate('users_template_bindings_replace', '/replace', 200, 'POST', replace, { operation: replace })
    expect(replaced).toMatchObject({ revision: Number(assigned!.revision) + 1, changes: expect.any(Array) })
    const remove = { requestId: crypto.randomUUID(), expectedRevision: replaced!.revision }
    const revoked = await mutate('users_template_bindings_delete', '/' + replacement, 200, 'DELETE', remove,
      { templateId: replacement, operation: { ...remove, mode: 'revoke' } })
    expect(revoked).toMatchObject({ revision: Number(replaced!.revision) + 1, changes: expect.any(Array) })
    expect(await definitionAudits(userId)).toEqual([
      { action: 'plan.binding.assign', source }, { action: 'plan.binding.replace', source }, { action: 'plan.binding.revoke', source },
    ])
  }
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

it('preserves update, renewal, pause, resume and revoke for package instances', async () => {
  const cookie = await login()
  const userResponse = await createFixtureAccount('instance-parity', password)
  expect(userResponse.status).toBe(201)
  const { user } = await userResponse.json<{ user: { id: string } }>()
  const plan = await createPlan(cookie, 'Instance parity')
  for (const source of ['web', 'mcp']) {
    const assigned = await adminApi(cookie, `/users/${user.id}/plans`, { planId: plan.id, durationMode: 'inherit' })
    expect(assigned.status).toBe(201)
    const { instance } = await assigned.json<{ instance: { id: string; version: number; expires_at: number } }>()
    const path = `/user-plans/${instance.id}`
    const update = { version: instance.version, remark: 'Updated' }
    const renew = { version: instance.version + 1, durationSeconds: 30 }
    for (const step of [
      { toolId: 'update', method: 'PATCH', suffix: '', body: update, status: 'active', expires: instance.expires_at },
      { toolId: 'renew', method: 'POST', suffix: '/renew', body: renew, status: 'active', expires: instance.expires_at + 30_000 },
      { toolId: 'pause', method: 'POST', suffix: '/pause', body: {}, status: 'paused', expires: instance.expires_at + 30_000 },
      { toolId: 'resume', method: 'POST', suffix: '/resume', body: {}, status: 'active', expires: instance.expires_at + 30_000 },
    ]) {
      const currentVersion = await db.prepare('SELECT version FROM user_plans WHERE id=?').bind(instance.id).first<number>('version')
      const web = source === 'web' ? await adminApi(cookie, path + step.suffix, step.body, step.method) : null
      if (web) expect(web.status).toBe(200)
      const result = web ? await web.json() : (await tool(`user_plan_${step.toolId}`, { id: instance.id, ...step.body })).structuredContent
      expect(result).toEqual({ instance: {
        ...instance, version: currentVersion! + 1, remark: 'Updated', status: step.status,
        expires_at: step.expires, updated_at: expect.any(String), p5_snapshot_id: null,
      } })
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      if (source === 'web') {
        const revoked = await adminApi(cookie, path, undefined, 'DELETE')
        expect(revoked.status).toBe(204)
        expect(await revoked.text()).toBe('')
      } else {
        expect((await tool('user_plan_revoke', { id: instance.id })).structuredContent)
          .toEqual({ id: instance.id, status: 'revoked' })
      }
    }
    expect(await db.prepare('SELECT status,version FROM user_plans WHERE id=?').bind(instance.id).first())
      .toEqual({ status: 'revoked', version: instance.version + 5 })
    expect(await definitionAudits(instance.id)).toEqual([
      { action: 'plan.instance.assign', source: 'web' },
      ...['patch', 'renew', 'pause', 'resume', 'revoke'].map(action => ({ action: `plan.instance.${action}`, source })),
    ])
  }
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
  expect(cancelled.structuredContent).toMatchObject({ taskId, state: 'cancelled' })
  expect((await tool('user_plans_batch_revoke_cancel', { taskId })).structuredContent).toEqual(cancelled.structuredContent)
  expect(await definitionAudits(taskId)).toEqual([
    { action: 'plan.instance.batch_revoke', source: 'mcp' },
    { action: 'plan.instance.batch_revoke_cancel', source: 'mcp' },
  ])
  const taskAudits = await db.prepare(`SELECT action, json_extract(detail,'$.source') AS source FROM audit_logs
    WHERE target_id=? AND action='plan.instance.batch_revoke'`).bind(taskId).all()
  expect(taskAudits.results).toEqual([{ action: 'plan.instance.batch_revoke', source: 'mcp' }])

  const pending = await queueBatchRevoke(db, 'usr_1', [{ id: instance.id, userId, version: instance.version + 1, status: 'active' }],
    { auditDetail: { source: 'web' } })
  const cancelPath = `/user-plans/batch-revoke/${pending.taskId}/cancel`
  const webCancel = await adminApi(cookie, cancelPath, {})
  expect(webCancel.status).toBe(200)
  const webResult = await webCancel.json<{ taskId: string; items: Record<string, unknown>[] }>()
  expect(webResult).toEqual({
    ...cancelled.structuredContent, taskId: pending.taskId,
    items: [{ instance_id: instance.id, user_id: userId, version: instance.version + 1,
      state: 'cancelled', error_code: null, finished_at: expect.any(Number) }],
  })
  const replay = await adminApi(cookie, cancelPath, {})
  expect(replay.status).toBe(200)
  expect(await replay.json()).toEqual(webResult)
  expect(await definitionAudits(pending.taskId)).toEqual([
    { action: 'plan.instance.batch_revoke', source: 'web' },
    { action: 'plan.instance.batch_revoke_cancel', source: 'web' },
  ])

  const otherPlan = await createPlan(cookie, '网页批量撤销')
  const second = await adminApi(cookie, '/users/' + userId + '/plans', { planId: otherPlan.id, durationMode: 'permanent' })
  expect(second.status).toBe(201)
  const { instance: other } = await second.json<{ instance: { id: string } }>()
  const web = await adminApi(cookie, '/user-plans/batch-revoke', { instanceIds: [other.id] })
  expect(web.status).toBe(202)
  const body = await web.json<{ taskId: string; state: string; count: number }>()
  expect(body).toEqual({ taskId: expect.any(String), state: 'queued', count: 1 })
  expect(JSON.stringify(body)).not.toContain('approval')
  expect(await definitionAudits(body.taskId)).toEqual([{ action: 'plan.instance.batch_revoke', source: 'web' }])
})

it('removes plan members through both entries with one audit per source', async () => {
  const cookie = await login()
  const ownerId = (await (await createFixtureAccount('member-owner', password)).json<{ user: { id: string } }>()).user.id
  const memberId = (await (await createFixtureAccount('member-guest', password)).json<{ user: { id: string } }>()).user.id
  const plan = await createPlan(cookie, 'Member removal plan')
  const assigned = await adminApi(cookie, '/users/' + ownerId + '/plans', { planId: plan.id, durationMode: 'permanent' })
  expect(assigned.status).toBe(201)
  const { instance } = await assigned.json<{ instance: { id: string } }>()
  const reason = '成员不再需要共享'
  async function activeMembership() {
    const id = crypto.randomUUID()
    const now = Date.now()
    await db.prepare(`INSERT INTO p5_subscription_memberships
      (id,instance_id,owner_user_id,member_user_id,status,invited_at,invite_expires_at,accepted_at,ended_at,version)
      VALUES (?,?,?,?,'active',?,?,?,NULL,1)`)
      .bind(id, instance.id, ownerId, memberId, now, now + 86_400_000, now).run()
    return id
  }

  const webMember = await activeMembership()
  const webKey = crypto.randomUUID()
  const web = await adminApi(cookie, `/user-plans/${instance.id}/members/${webMember}`,
    { reason, idempotencyKey: webKey }, 'DELETE')
  expect(web.status).toBe(200)
  const webBody = await web.json<Record<string, unknown>>()
  expect(webBody).toMatchObject({ membershipId: webMember, instanceId: instance.id, status: 'removed', version: 2 })

  const mcpMember = await activeMembership()
  const mcp = await tool('user_plans_members_delete', {
    instanceId: instance.id, membershipId: mcpMember, reason, key: crypto.randomUUID(),
  })
  expect(mcp.structuredContent).toEqual({
    ...webBody, membershipId: mcpMember,
    invitedAt: expect.any(Number), inviteExpiresAt: expect.any(Number),
    acceptedAt: expect.any(Number), endedAt: expect.any(Number),
  })
  const replay = await tool('user_plans_members_delete', {
    instanceId: instance.id, membershipId: mcpMember, reason, key: crypto.randomUUID(),
  })
  expect(replay.structuredContent).toEqual(mcp.structuredContent)

  const sources = await db.prepare(`SELECT json_extract(detail,'$.source') AS source FROM audit_logs
    WHERE action='plan.membership.admin_remove' AND target_id IN (?,?) ORDER BY source`).bind(webMember, mcpMember).all()
  expect(sources.results).toEqual([{ source: 'mcp' }, { source: 'web' }])
  const evidence = await db.prepare(`SELECT detail FROM audit_logs WHERE action='plan.membership.admin_remove' AND target_id=?`)
    .bind(mcpMember).all<{ detail: string }>()
  expect(JSON.parse(evidence.results[0].detail)).toMatchObject({ source: 'mcp', reasonProvided: true })
  expect(JSON.stringify(evidence.results)).not.toContain(reason)
})

it('submits and cancels batch assignments through both entries', async () => {
  const cookie = await login()
  const account = await createFixtureAccount('batch-assignment-user', password)
  expect(account.status).toBe(201)
  const { user: { id: userId } } = await account.json<{ user: { id: string } }>()
  const plan = await createPlan(cookie, 'Batch assignment parity')
  const snapshot = crypto.randomUUID()
  await db.prepare(`INSERT INTO p5_plan_snapshots(id,plan_id,definition_version,config_json,created_at)
    VALUES (?,?,?,?,?)`).bind(snapshot, plan.id, plan.version, JSON.stringify({
    name: plan.name, groupIds: [], nodeIds: [], duration: { unit: 'second', value: 86400 },
    quotaKind: 'unknown', quotaBytes: null, templateId: null, templateVersionId: null,
  }), Date.now()).run()
  const input = {
    planId: plan.id, templateVersionId: snapshot, userIds: [userId], idempotencyKey: crypto.randomUUID(),
  }
  const path = '/plan-assignments'
  const web = await adminApi(cookie, path, input)
  expect(web.status).toBe(202)
  const webJob = await web.json<{ jobId: string; state: string }>()
  expect(webJob).toEqual({ jobId: expect.any(String), state: 'queued' })
  expect((await adminApi(cookie, path, input)).status).toBe(200)
  const webCreates = (await definitionAudits(webJob.jobId)).filter(row => row.action === 'plan.assignment.create')
  expect(webCreates).toEqual([{ action: 'plan.assignment.create', source: 'web' }])

  const delegatedInput = { ...input, idempotencyKey: crypto.randomUUID() }
  const delegated = await tool('plan_assignments_create', delegatedInput)
  expect(delegated.structuredContent).toEqual({ jobId: expect.any(String), state: 'queued', replayed: false })
  expect((await tool('plan_assignments_create', delegatedInput)).structuredContent).toEqual(delegated.structuredContent)
  const jobId = String(delegated.structuredContent?.jobId)
  const cancelled = await tool('plan_assignments_cancel', { jobId })
  expect(cancelled.structuredContent).toEqual({ jobId, state: 'cancelled' })
  expect((await tool('plan_assignments_cancel', { jobId })).structuredContent).toEqual(cancelled.structuredContent)
  expect(await definitionAudits(jobId)).toEqual([
    { action: 'plan.assignment.create', source: 'mcp' }, { action: 'plan.assignment.cancel', source: 'mcp' },
  ])

  // The web submit route starts its runner immediately. Seed a queued job so
  // this cancellation exercises a pending item regardless of runner timing.
  const pending = await submitAssignment(db, 'usr_1', { ...input, idempotencyKey: crypto.randomUUID() }, crypto.randomUUID(),
    { auditDetail: { source: 'web' } })
  const cancelPath = `${path}/${pending.job.jobId}/cancel`
  const cancelledWeb = await adminApi(cookie, cancelPath, {})
  expect(cancelledWeb.status).toBe(200)
  const cancelResult = { jobId: pending.job.jobId, state: 'cancelled' }
  expect(await cancelledWeb.json()).toEqual(cancelResult)
  const repeatedWeb = await adminApi(cookie, cancelPath, {})
  expect(repeatedWeb.status).toBe(200)
  expect(await repeatedWeb.json()).toEqual(cancelResult)
  expect(await definitionAudits(pending.job.jobId)).toEqual([
    { action: 'plan.assignment.create', source: 'web' }, { action: 'plan.assignment.cancel', source: 'web' },
  ])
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

  const instancePath = `/user-plans/${instance.id}/subscription-link`
  const userPath = `/users/${userId}`
  for (const [path, name, args, mode, target] of [
    [instancePath, 'user_plans_subscription_link', { instanceId: instance.id }, 'copy', instance.id],
    [`${userPath}/reset-aggregate-token`, 'users_reset_aggregate_token', { userId }, 'reset', userId],
    [`${userPath}/aggregate-subscription-link`, 'users_aggregate_subscription_link', { userId }, 'copy', userId],
  ] as const) {
    const response = await adminApi(cookie, path, {})
    expect(response.status).toBe(200)
    const shown = await response.json<{ token: string; subscriptionUrl: string | null }>()
    expect(shown).toEqual({ token: expect.any(String), subscriptionUrl: shown.subscriptionUrl })
    const result = await tool(name, args)
    expect(result.structuredContent).toEqual({
      userId, instanceId: 'instanceId' in args ? args.instanceId : null,
      mode, rotated: mode === 'reset', maskedUrl: shown.subscriptionUrl === null ? null : expect.stringContaining('••••••••'),
    })
    expect(JSON.stringify(result).includes(shown.token)).toBe(false)
    const logs = await db.prepare(`SELECT detail FROM audit_logs WHERE action=? AND target_id=? ORDER BY rowid`)
      .bind(`plan.token.${mode}`, target).all<{ detail: string }>()
    expect(logs.results.map(log => JSON.parse(log.detail).source)).toEqual(['web', 'mcp'])
    expect(JSON.stringify(logs).includes(shown.token)).toBe(false)
  }

  const revision = await db.prepare(`SELECT count(*) AS revision FROM subscription_tokens
    WHERE scope='aggregate' AND user_id=?`).bind(userId).first<number>('revision')
  expect(revision).toBeGreaterThan(0)
  const lastAudit = await db.prepare('SELECT max(rowid) AS last FROM audit_logs').first<number>('last')
  const reset = await adminApi(cookie, `${userPath}/subscription/reset-token`, { expectedRevision: revision })
  expect(reset.status).toBe(200)
  expect(await reset.json()).toEqual({ revision: revision! + 1 })
  const delegatedReset = await tool('users_subscription_reset_token', { userId, expectedRevision: revision! + 1 })
  expect(delegatedReset.structuredContent).toEqual({ revision: revision! + 2 })
  const resetAudits = await db.prepare(`SELECT json_extract(detail,'$.source') AS source
    FROM audit_logs WHERE action='plan.token.reset' AND target_id=? AND rowid>? ORDER BY rowid`).bind(userId, lastAudit).all()
  expect(resetAudits.results).toEqual([{ source: 'web' }, { source: 'mcp' }])
})

it('keeps redeem codes out of the tool result and reveals them once', async () => {
  const cookie = await login()
  const plan = await createPlan(cookie, '兑换套餐')
  const bindings = {
    ...env,
    P5_REDEMPTION_FINGERPRINT_KEY: toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
    REDEMPTION_HMAC_KEYS: JSON.stringify({ active: 'v1', keys: { v1: toBase64Url(crypto.getRandomValues(new Uint8Array(32))) } }),
  }
  const input = { planId: plan.id, quantity: 2 }
  const web = await app.fetch(new Request(TEST_ORIGIN + '/api/admin/redeem-codes', jsonRequest(input, withCookie(cookie))), bindings)
  expect(web.status).toBe(201)
  type Code = { id: string; code: string; tail: string }
  const created = await web.json<{ batchId: string; codes: Code[] }>()
  expect(created.codes[0].code).toEqual(expect.any(String))
  const key = crypto.randomUUID()
  const mcpRequest = (args: Record<string, unknown>) => app.fetch(new Request(endpoint, {
    method: 'POST',
    headers: { authorization: `Bearer ${access}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'redeem_codes_create', arguments: args } }),
  }), bindings)
  const firstResponse = await mcpRequest({ ...input, key })
  expect(firstResponse.status).toBe(200)
  const first = await firstResponse.json<{ result: { structuredContent?: { batchId: string; tails: string[]; deliveryId: string; deliveryUrl: string }; content?: { text: string }[] } }>()
  expect(first.result.structuredContent?.tails).toHaveLength(2)
  expect(JSON.stringify(first.result)).not.toContain(created.codes[0].code)
  expect(first.result.structuredContent?.deliveryUrl).toContain('delivery=')
  const replay = await (await mcpRequest({ ...input, key })).json<{ result: { structuredContent?: { deliveryId: string } } }>()
  expect(replay.result.structuredContent?.deliveryId).toBe(first.result.structuredContent?.deliveryId)
  const deliveryId = first.result.structuredContent!.deliveryId
  const reveal = await app.fetch(new Request(TEST_ORIGIN + '/api/admin/plan-deliveries/' + deliveryId, withCookie(cookie, { method: 'POST', headers: { origin: TEST_ORIGIN } })), bindings)
  expect(reveal.status).toBe(200)
  const payload = await reveal.json<{ codes: Code[] }>()
  expect(payload.codes[0].code).toEqual(expect.any(String))
  expect(JSON.stringify(first.result)).not.toContain(payload.codes[0].code)
  const repeat = await app.fetch(new Request(TEST_ORIGIN + '/api/admin/plan-deliveries/' + deliveryId, withCookie(cookie, { method: 'POST', headers: { origin: TEST_ORIGIN } })), bindings)
  expect(repeat.status).toBe(409)
  const audit = await db.prepare("SELECT detail FROM audit_logs WHERE action='plan.redeem_code.create'").all<{ detail: string }>()
  expect(audit.results.some(row => row.detail.includes(payload.codes[0].code))).toBe(false)

  for (const [source, batchId, codes] of [
    ['web', created.batchId, created.codes], ['mcp', first.result.structuredContent!.batchId, payload.codes],
  ] as const) {
    const username = `${source}-redeem-writes`
    expect((await createFixtureAccount(username, password)).status).toBe(201)
    const recipient = await login(username, password)
    const redeemed = await app.fetch(new Request(`${TEST_ORIGIN}/api/me/redeem`,
      jsonRequest({ code: codes[0].code, idempotencyKey: crypto.randomUUID() }, withCookie(recipient))), bindings)
    expect(redeemed.status).toBe(201)

    const used = codes[0]
    const unused = codes[1]
    const patch = { remark: 'Reviewed for parity' }
    const response = source === 'web' ? await adminApi(cookie, `/redeem-codes/${used.id}`, patch, 'PATCH') : null
    if (response) expect(response.status).toBe(200)
    const updated = response ? await response.json() : (await tool('redeem_codes_update', { codeId: used.id, ...patch })).structuredContent
    expect(updated).toMatchObject({ code: { id: used.id, tail: used.tail, ...patch } })
    expect(JSON.stringify(updated).includes(used.code)).toBe(false)

    for (let attempt = 0; attempt < 2; attempt++) {
      if (source === 'web') {
        const disabled = await adminApi(cookie, `/redeem-code-batches/${batchId}/disable`, {})
        expect(disabled.status).toBe(204)
        expect(await disabled.text()).toBe('')
      } else {
        expect((await tool('redeem_code_batches_disable', { batchId })).structuredContent).toEqual({ batchId, disabled: true })
      }
    }
    expect(await db.prepare('SELECT disabled_at FROM p5_redeem_batches WHERE id=?').bind(batchId).first('disabled_at')).toEqual(expect.any(Number))

    const archivedWeb = source === 'web' ? await adminApi(cookie, `/redeem-codes/${used.id}`, undefined, 'DELETE') : null
    if (archivedWeb) expect(archivedWeb.status).toBe(200)
    const archived = archivedWeb ? await archivedWeb.json() : (await tool('redeem_codes_delete', { codeId: used.id })).structuredContent
    expect(archived).toMatchObject({ archived: true, code: { id: used.id, tail: used.tail, enabled: false } })
    expect(JSON.stringify(archived).includes(used.code)).toBe(false)
    expect(await db.prepare('SELECT count(*) AS count FROM redemptions WHERE code_id=?').bind(used.id).first('count')).toBe(1)

    if (source === 'web') {
      const deleted = await adminApi(cookie, `/redeem-codes/${unused.id}`, undefined, 'DELETE')
      expect(deleted.status).toBe(204)
      expect(await deleted.text()).toBe('')
    } else {
      expect((await tool('redeem_codes_delete', { codeId: unused.id })).structuredContent).toEqual({ archived: false })
    }
    expect(await db.prepare('SELECT id FROM redeem_codes WHERE id=?').bind(unused.id).first()).toBeNull()
    expect((await definitionAudits(used.id)).filter(log => String(log.action).startsWith('plan.redeem_code.'))).toEqual([
      { action: 'plan.redeem_code.update', source }, { action: 'plan.redeem_code.archive', source },
    ])
    expect(await definitionAudits(unused.id)).toEqual([{ action: 'plan.redeem_code.delete', source }])
    expect((await definitionAudits(batchId)).filter(log => log.action === 'plan.redeem_batch.disable'))
      .toEqual([{ action: 'plan.redeem_batch.disable', source }])
  }
})

it('stores MCP redeem-code deliveries AES-GCM encrypted and purges expired payloads on cleanup', async () => {
  const cookie = await login()
  const plan = await createPlan(cookie, '加密兑换套餐')
  const bindings = {
    ...env,
    P5_REDEMPTION_FINGERPRINT_KEY: toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
    REDEMPTION_HMAC_KEYS: JSON.stringify({ active: 'v1', keys: { v1: toBase64Url(crypto.getRandomValues(new Uint8Array(32))) } }),
  }
  const mcpRequest = (args: Record<string, unknown>) => app.fetch(new Request(endpoint, {
    method: 'POST',
    headers: { authorization: `Bearer ${access}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'redeem_codes_create', arguments: args } }),
  }), bindings)
  const createdResponse = await mcpRequest({ planId: plan.id, quantity: 1, key: crypto.randomUUID() })
  expect(createdResponse.status).toBe(200)
  const created = await createdResponse.json<{ result: { structuredContent?: { deliveryId: string } } }>()
  const deliveryId = created.result.structuredContent!.deliveryId
  const stored = await db.prepare('SELECT payload FROM mcp_sensitive_deliveries WHERE id=?')
    .bind(deliveryId).first<{ payload: string }>()
  // F08: the stored payload is an AES-GCM envelope, never plaintext codes.
  expect(JSON.parse(stored!.payload)).toMatchObject({ encrypted: { algorithm: 'AES-GCM' } })

  const reveal = await app.fetch(new Request(TEST_ORIGIN + '/api/admin/plan-deliveries/' + deliveryId, withCookie(cookie, { method: 'POST', headers: { origin: TEST_ORIGIN } })), bindings)
  expect(reveal.status).toBe(200)
  const payload = await reveal.json<{ codes: Array<{ code: string }> }>()
  expect(payload.codes[0].code).toEqual(expect.any(String))
  expect(stored!.payload).not.toContain(payload.codes[0].code)

  // F08: expired unclaimed payloads are wiped by the cron cleanup, and any
  // leftover legacy plaintext payload is wiped on every sweep regardless of
  // expiry (matching migration 0069); a live AES-GCM envelope stays intact.
  await db.prepare(`INSERT INTO mcp_sensitive_deliveries (id, grant_id, action_id, payload, expires_at, created_at)
    VALUES ('dl_expired', ?, 'redeem_codes_create', ?, ?, ?)`)
    .bind(grant, JSON.stringify({ secret: 'expired-secret' }), Date.now() - 1_000, Date.now() - 600_000).run()
  await db.prepare(`INSERT INTO mcp_sensitive_deliveries (id, grant_id, action_id, payload, expires_at, created_at)
    VALUES ('dl_live_legacy', ?, 'redeem_codes_create', ?, ?, ?)`)
    .bind(grant, JSON.stringify({ secret: 'live-legacy-plaintext' }), Date.now() + 600_000, Date.now()).run()
  await db.prepare(`INSERT INTO mcp_sensitive_deliveries (id, grant_id, action_id, payload, expires_at, created_at)
    VALUES ('dl_live_encrypted', ?, 'redeem_codes_create', ?, ?, ?)`)
    .bind(grant, JSON.stringify({ encrypted: { algorithm: 'AES-GCM', value: 'opaque' } }), Date.now() + 600_000, Date.now()).run()
  await runMcpCleanup(env)
  const expiredRow = await db.prepare('SELECT payload FROM mcp_sensitive_deliveries WHERE id=?').bind('dl_expired').first<{ payload: string }>()
  const legacyRow = await db.prepare('SELECT payload FROM mcp_sensitive_deliveries WHERE id=?').bind('dl_live_legacy').first<{ payload: string }>()
  const encryptedRow = await db.prepare('SELECT payload FROM mcp_sensitive_deliveries WHERE id=?').bind('dl_live_encrypted').first<{ payload: string }>()
  expect(expiredRow?.payload).toBe('null')
  expect(legacyRow?.payload).toBe('null')
  expect(encryptedRow?.payload).toBe(JSON.stringify({ encrypted: { algorithm: 'AES-GCM', value: 'opaque' } }))
})
