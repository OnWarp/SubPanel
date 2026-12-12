import { readCatalog } from '../../../worker/catalog/repository'
import { app } from '../../../worker/app'
import schema from '../../../migrations/0031_plan_schema.sql?raw'
import schemaDown from '../../../migrations/down/0031_plan_schema.down.sql?raw'
import groups from '../../../migrations/0032_group_metadata.sql?raw'
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { installP5Schema, planFixtureReset, splitSqlStatements } from './d1'
import { createFixtureAccount, jsonRequest, login, setupContractedAdmin, TEST_ORIGIN, withCookie } from './helpers'

const db = env.DB
const password = 'a synthetic test password'
let adminCookie: string
let member: { id: string; cookie: string }
let groupId: string

const run = (sql: string) => db.batch(splitSqlStatements(sql).map((statement) => db.prepare(statement)))
const call = (path: string, cookie?: string, body?: unknown, method = 'POST') => {
  const init = body === undefined
    ? withCookie(cookie ?? '', { method, headers: { origin: TEST_ORIGIN } })
    : jsonRequest(body, withCookie(cookie ?? '', { method }))
  return app.fetch(new Request(TEST_ORIGIN + path, cookie ? init : { method, headers: { origin: TEST_ORIGIN } }), env)
}
const errorOf = async (response: Response) => {
  const body = await response.json<{ error: { code: string; message: string; details?: { plans?: Array<{ id: string; name: string; status: string }> } } }>()
  return { status: response.status, ...body.error }
}

beforeEach(async () => {
  await run(planFixtureReset(schemaDown))
  await setupContractedAdmin()
  await run(schema)
  await installP5Schema(db)
  const columns = await db.prepare('PRAGMA table_info(groups)').all<{ name: string }>()
  if (!columns.results.some((column) => column.name === 'enabled')) await run(groups)
  const created = await (await createFixtureAccount('member', password)).json<{ user: { id: string } }>()
  adminCookie = await login()
  member = { id: created.user.id, cookie: await login('member', password) }
  const credentials = btoa('aes-128-gcm:fixture')
  const source = await call('/api/admin/catalog/sources', adminCookie, {
    name: 'Fixture source', type: 'manual', content: `ss://${credentials}@one.test:8388#Same`,
  })
  expect(source.status).toBe(201)
  const catalog = await readCatalog(env)
  const nodeId = catalog.nodes[0]?.id
  const group = await call('/api/admin/catalog/groups', adminCookie, {
    name: '管理员节点组', sourceIds: [], includedNodeIds: nodeId ? [nodeId] : [], excludedNodeIds: [], nodeOrder: [],
  })
  expect(group.status).toBe(201)
  groupId = (await group.json<{ group: { id: string } }>()).group.id
})

it('rejects non-admins and uses the plan definition collection', async () => {
  expect((await errorOf(await call('/api/admin/plan-definitions?limit=1', member.cookie, undefined, 'GET'))).code).toBe('ADMIN_REQUIRED')
  expect((await errorOf(await call('/api/admin/plan-definitions', member.cookie, {
    name: '拒绝', nodeGroupIds: [groupId], durationSeconds: 86400,
  }))).code).toBe('ADMIN_REQUIRED')
  expect((await errorOf(await call('/api/admin/redeem-codes', member.cookie, undefined, 'GET'))).code).toBe('ADMIN_REQUIRED')

  const created = await call('/api/admin/plan-definitions', adminCookie, {
    name: '标准套餐', description: '说明', remark: '内部备注', nodeGroupIds: [groupId], durationSeconds: 7 * 86400, enabled: true,
  })
  expect(created.status).toBe(201)
  const plan = (await created.json<{ plan: { id: string; nodeCount: number; status: string; note: string; userCount: number; version: number } }>()).plan
  expect(plan).toMatchObject({ status: 'enabled', note: '内部备注', userCount: 0, version: 1 })
  expect(plan.nodeCount).toBeGreaterThanOrEqual(1)

  const unfiltered = await call('/api/admin/plan-definitions', adminCookie, undefined, 'GET')
  expect(unfiltered.status).toBe(200)
  expect(await unfiltered.json()).toMatchObject({ plans: [{ id: plan.id, nodeGroupIds: [groupId] }] })

  const listed = await call('/api/admin/plan-definitions?limit=20&search=内部备注', adminCookie, undefined, 'GET')
  expect(await listed.json()).toMatchObject({ plans: [{ id: plan.id, status: 'enabled', userCount: 0 }] })
  const hidden = await call('/api/admin/plan-definitions?limit=20&status=disabled', adminCookie, undefined, 'GET')
  expect((await hidden.json<{ plans: Array<{ id: string }> }>()).plans.map((item) => item.id)).not.toContain(plan.id)

  const preview = await call('/api/admin/plan-definitions/preview', adminCookie, { nodeGroupIds: [groupId] })
  expect(preview.status).toBe(200)
  expect(await preview.json()).toMatchObject({ nodeGroups: [{ id: groupId }], emptyGroupIds: [] })

  const missingGroup = await errorOf(await call('/api/admin/plan-definitions', adminCookie, {
    name: '缺组', nodeGroupIds: ['missing-group'], durationSeconds: 86400,
  }))
  expect(missingGroup).toMatchObject({ status: 400, code: 'GROUP_NOT_FOUND' })

  const untouched = await call(`/api/admin/plan-definitions/${plan.id}`, adminCookie, {}, 'DELETE')
  expect(untouched.status).toBe(422)
  expect((await call(`/api/admin/plan-definitions/${plan.id}`, adminCookie, undefined, 'GET')).status).toBe(200)

  const key = crypto.randomUUID()
  const assign = await call(`/api/admin/users/${member.id}/plans`, adminCookie, {
    planId: plan.id, durationMode: 'inherit', idempotencyKey: key,
  })
  expect(assign.status).toBe(201)
  const replay = await call(`/api/admin/users/${member.id}/plans`, adminCookie, {
    planId: plan.id, durationMode: 'inherit', idempotencyKey: key,
  })
  expect(replay.status).toBe(200)
  expect(await replay.json()).toMatchObject({ replayed: true, token: null })
  expect(await db.prepare('SELECT count(*) AS count FROM user_plans WHERE user_id=?').bind(member.id).first<number>('count')).toBe(1)

  const detail = await call(`/api/admin/plan-definitions/${plan.id}`, adminCookie, undefined, 'GET')
  expect(await detail.json()).toMatchObject({ plan: { userCount: 1, instanceCount: 1 } })
  const references = await call(`/api/admin/catalog/groups/${groupId}/plans`, adminCookie, undefined, 'GET')
  expect(await references.json()).toEqual({ plans: [{ id: plan.id, name: '标准套餐', status: 'enabled' }] })
  const blocked = await errorOf(await call(`/api/admin/catalog/groups/${groupId}`, adminCookie, undefined, 'DELETE'))
  expect(blocked.status).toBe(409)
  expect(blocked.code).toBe('GROUP_IN_USE')
  expect(blocked.message).toBe('请先解除引用：套餐 标准套餐')
  expect(blocked.details).toEqual({
    subscriptions: 0, templates: 0, activePlans: 0, plans: [{ id: plan.id, name: '标准套餐', status: 'enabled' }],
  })
  const previewGroup = () => call('/api/admin/catalog/groups/preview', adminCookie, {
    groupId, client: 'mihomo',
    input: { name: '预览', sourceIds: [], includedNodeIds: [], excludedNodeIds: [], nodeOrder: [] },
  })
  expect(await (await previewGroup()).json()).toMatchObject({ affectedSubscriptions: 1 })
  expect((await call(`/api/admin/catalog/groups/${groupId}`, adminCookie, undefined, 'GET')).status).not.toBe(404)

  const archived = await call(`/api/admin/plan-definitions/${plan.id}`, adminCookie, { version: plan.version }, 'DELETE')
  expect(archived.status).toBe(204)
  const after = await call(`/api/admin/plan-definitions/${plan.id}`, adminCookie, undefined, 'GET')
  expect(await after.json()).toMatchObject({ plan: { status: 'archived' } })
  expect(await (await previewGroup()).json()).toMatchObject({ affectedSubscriptions: 0 })
  expect(await errorOf(await call(`/api/admin/catalog/groups/${groupId}`, adminCookie, undefined, 'DELETE')))
    .toMatchObject({ status: 409, details: { plans: [{ id: plan.id, status: 'archived' }] } })
})

it('lists, creates and archives plan definitions through the plans routes', async () => {
  const plans = '/api/admin/plans'
  const definitions = '/api/admin/plan-definitions'
  const body = { name: '兼容套餐', nodeGroupIds: [groupId], durationSeconds: 86400 }
  expect((await call(plans, adminCookie, { name: '旧计划', durationDays: 30, groupIds: [] })).status).toBe(404)

  const created = await call(plans, adminCookie, body)
  expect(created.status).toBe(201)
  const { plan } = await created.json<{ plan: { id: string; version: number } }>()
  expect(plan).toMatchObject({ name: '兼容套餐', nodeGroupIds: [groupId], status: 'enabled', version: 1 })

  for (const query of ['', '?limit=1&status=enabled']) {
    const listed = await call(plans + query, adminCookie, undefined, 'GET')
    expect(listed.status).toBe(200)
    const canonical = await call(definitions + query, adminCookie, undefined, 'GET')
    const result = await listed.json()
    expect(result).toEqual(await canonical.json())
    expect(result).toMatchObject({ plans: [{ id: plan.id }] })
  }

  const path = `${plans}/${plan.id}`
  expect((await call(path, adminCookie, undefined, 'DELETE')).status).toBe(404)
  expect((await call(path, adminCookie, { version: String(plan.version) }, 'DELETE')).status).toBe(404)
  expect(await errorOf(await call(path, adminCookie, { version: plan.version + 1 }, 'DELETE')))
    .toMatchObject({ status: 409, code: 'CONFLICT' })
  expect((await call(path, adminCookie, { version: plan.version }, 'DELETE')).status).toBe(204)
  const detail = await call(`${definitions}/${plan.id}`, adminCookie, undefined, 'GET')
  expect(await detail.json()).toMatchObject({ plan: { id: plan.id, status: 'archived' } })
})

async function deletionFixture() {
  const response = await call('/api/admin/plan-definitions', adminCookie, {
    name: '待删除套餐', nodeGroupIds: [groupId], durationSeconds: null,
  })
  expect(response.status).toBe(201)
  return (await response.json<{ plan: { id: string; version: number } }>()).plan
}

it('permanently deletes an unused definition and its group links, with an audit record', async () => {
  const { id, version } = await deletionFixture()
  const path = `/api/admin/plan-definitions/${id}`
  expect(await errorOf(await call(`${path}/permanent`, member.cookie, { version }, 'DELETE')))
    .toMatchObject({ status: 403, code: 'ADMIN_REQUIRED' })
  expect(await errorOf(await call(`${path}/permanent`, adminCookie, { version: version + 1 }, 'DELETE')))
    .toMatchObject({ status: 409, code: 'CONFLICT' })
  expect((await call(`${path}/permanent`, adminCookie, { version }, 'DELETE')).status).toBe(204)
  expect((await call(path, adminCookie, undefined, 'GET')).status).toBe(404)
  expect(await db.prepare('SELECT 1 FROM plan_node_groups WHERE plan_id=?').bind(id).first()).toBeNull()
  expect(await db.prepare('SELECT 1 FROM groups WHERE id=?').bind(groupId).first()).not.toBeNull()
  expect(await db.prepare("SELECT 1 FROM audit_logs WHERE target_id=? AND action='plan.definition.delete'").bind(id).first()).not.toBeNull()
})

it('archives a definition without changing existing instance access or expiry', async () => {
  const { id, version } = await deletionFixture()
  const path = `/api/admin/plans/${id}`
  const assign = () => call(`/api/admin/users/${member.id}/plans`, adminCookie, { planId: id, durationMode: 'custom', durationSeconds: 86400 })
  const assigned = await assign()
  expect(assigned.status).toBe(201)
  const { instance } = await assigned.json<{ instance: { id: string } }>()
  const readInstance = () => db.prepare('SELECT * FROM user_plans WHERE id=?').bind(instance.id).first()
  const before = await readInstance()

  expect((await call(path, adminCookie, { version }, 'DELETE')).status).toBe(204)
  expect(await (await call(path, adminCookie, undefined, 'GET')).json())
    .toMatchObject({ plan: { status: 'archived', enabled: 1, archived_at: expect.any(String), instanceCount: 1 } })
  expect(await readInstance()).toEqual(before)
  const active = await call(`${path}/users?status=active`, adminCookie, undefined, 'GET')
  expect(active.status).toBe(200)
  expect(await active.json()).toMatchObject({ instances: [{ id: instance.id, plan_enabled: 1, expires_at: expect.any(Number) }] })
  expect(await errorOf(await assign())).toMatchObject({ status: 409, code: 'PLAN_NOT_ASSIGNABLE' })
})

it('blocks permanent deletion for active and revoked instances and still permits archive', async () => {
  const { id, version } = await deletionFixture()
  const path = `/api/admin/plan-definitions/${id}`
  const assigned = await call(`/api/admin/users/${member.id}/plans`, adminCookie, { planId: id, durationMode: 'inherit' })
  expect(assigned.status).toBe(201)
  const { instance } = await assigned.json<{ instance: { id: string } }>()
  const hardDelete = () => call(`${path}/permanent`, adminCookie, { version }, 'DELETE')
  expect(await errorOf(await hardDelete())).toMatchObject({ status: 409, code: 'PLAN_HAS_INSTANCES', message: '套餐已有实例，无法删除' })
  expect((await call(`/api/admin/user-plans/${instance.id}`, adminCookie, undefined, 'DELETE')).status).toBe(204)
  expect(await errorOf(await hardDelete())).toMatchObject({ status: 409, code: 'PLAN_HAS_INSTANCES', message: '套餐已有实例，无法删除' })
  expect((await call(path, adminCookie, { version }, 'DELETE')).status).toBe(204)
  expect(await (await call(path, adminCookie, undefined, 'GET')).json())
    .toMatchObject({ plan: { status: 'archived', instanceCount: 0, stats: { total: 1, revoked: 1 } } })
  expect(await db.prepare('SELECT status FROM user_plans WHERE id=?').bind(instance.id).first('status')).toBe('revoked')
})

it('blocks permanent deletion while an unused redeem code references the definition', async () => {
  const { id, version } = await deletionFixture()
  const path = `/api/admin/plan-definitions/${id}/permanent`
  await db.prepare(`INSERT INTO redeem_codes
    (id, code_digest, digest_key_version, tail, plan_id, duration_mode, max_uses)
    VALUES ('fixture-code', 'fixture-digest', 'fixture-key', '1234', ?, 'permanent', 1)`).bind(id).run()
  expect(await errorOf(await call(path, adminCookie, { version }, 'DELETE')))
    .toMatchObject({ status: 409, code: 'PLAN_HAS_REDEEM_CODES', message: '套餐仍有关联兑换码，无法删除' })
  expect(await db.prepare('SELECT 1 FROM plan_node_groups WHERE plan_id=?').bind(id).first()).not.toBeNull()
  expect((await call('/api/admin/redeem-codes/fixture-code', adminCookie, undefined, 'DELETE')).status).toBe(204)
  expect((await call(path, adminCookie, { version }, 'DELETE')).status).toBe(204)
})

it('validates batch input, resumes queued items and gives each item at most one instance', async () => {
  const { previewAssignment, submitAssignment, runAssignments, readAssignment, cancelAssignment } =
    await import('../../../worker/plans/assignments')
  const created = await call('/api/admin/plan-definitions', adminCookie, { name: '批量', nodeGroupIds: [groupId], durationSeconds: 60 })
  expect(created.status).toBe(201)
  const { plan } = await created.json<{ plan: { id: string } }>()
  const snapshotId = crypto.randomUUID()
  await db.prepare('INSERT INTO p5_plan_snapshots(id,plan_id,definition_version,template_version_id,config_json,created_at) VALUES (?,?,1,NULL,?,?)')
    .bind(snapshotId, plan.id, JSON.stringify({ name: '批量', groupIds: [groupId], nodeIds: [],
      duration: { unit: 'second', value: 60 }, quotaKind: 'unknown', quotaBytes: null,
      templateId: null, templateVersionId: null }), Date.now()).run()
  const { user: other } = await (await createFixtureAccount('batch-disabled', password)).json<{ user: { id: string } }>()
  await db.prepare('UPDATE users SET enabled=0 WHERE id=?').bind(other.id).run()
  const input = { planId: plan.id, templateVersionId: snapshotId, userIds: [member.id, other.id, member.id], idempotencyKey: crypto.randomUUID() }
  expect(await previewAssignment(db, input)).toMatchObject({ summary: { total: 2, eligible: 1, excluded: 1 },
    candidates: expect.arrayContaining([{ userId: other.id, username: 'batch-disabled', exclusionReason: 'USER_UNAVAILABLE' }]) })
  await expect(previewAssignment(db, { ...input, userIds: Array.from({ length: 101 }, (_, index) => String(index)) })).rejects.toMatchObject({ status: 400 })
  await expect(previewAssignment(db, { ...input, userIds: ['unknown'] })).rejects.toMatchObject({ status: 400 })
  const actor = (await db.prepare("SELECT id FROM users WHERE role='admin'").first<string>('id'))!
  const requestId = crypto.randomUUID()
  const { job } = await submitAssignment(db, actor, input, requestId)
  expect(await submitAssignment(db, actor, { ...input, userIds: [other.id, member.id] }, requestId)).toMatchObject({ replayed: true, job })
  await expect(submitAssignment(db, actor, { ...input, remark: 'changed' }, requestId)).rejects.toMatchObject({ status: 409 })
  const pending = await submitAssignment(db, actor, { ...input, idempotencyKey: crypto.randomUUID() }, requestId)
  expect(await cancelAssignment(db, actor, pending.job.jobId, requestId)).toMatchObject({ state: 'cancelled' })
  await db.prepare("UPDATE p5_assignment_jobs SET state='running' WHERE id=?").bind(job.jobId).run()
  await Promise.all([runAssignments(env), runAssignments(env)])
  expect(await readAssignment(db, actor, job.jobId, 20)).toMatchObject({ state: 'completed', counts: { success: 1, failed: 1 } })
  expect(await readAssignment(db, actor, pending.job.jobId, 20)).toMatchObject({ counts: { cancelled: 2 } })
  expect(await db.prepare('SELECT count(*) AS count FROM user_plans WHERE p5_snapshot_id=?').bind(snapshotId).first('count')).toBe(1)
})

it('returns batch HTTP status codes for first submission, replay and changed input', async () => {
  const { exports } = await import('cloudflare:workers')
  const created = await call('/api/admin/plan-definitions', adminCookie, { name: '批量 API', nodeGroupIds: [], durationSeconds: 60 })
  expect(created.status).toBe(201)
  const { plan } = await created.json<{ plan: { id: string } }>()
  const snapshotId = crypto.randomUUID()
  await db.prepare(`INSERT INTO p5_plan_snapshots(id,plan_id,definition_version,config_json,created_at)
    VALUES (?,?,1,?,?)`).bind(snapshotId,plan.id,JSON.stringify({ name: '批量 API', groupIds: [], nodeIds: [],
    duration: { unit: 'second', value: 60 }, quotaKind: 'unknown', quotaBytes: null,
    templateId: null, templateVersionId: null }),Date.now()).run()
  const path = '/api/admin/plan-assignments'
  const input = { planId: plan.id, templateVersionId: snapshotId, userIds: [member.id], idempotencyKey: crypto.randomUUID() }
  const submit = (body: unknown) => exports.default.fetch(new URL(path, TEST_ORIGIN), withCookie(adminCookie,jsonRequest(body)))
  const response = await submit(input)
  expect(response.status).toBe(202)
  const { jobId } = await response.json<{ jobId: string }>()
  const replay = await submit(input)
  expect(replay.status).toBe(200)
  expect(await replay.json()).toMatchObject({ jobId })
  expect((await submit({ ...input, remark: 'changed' })).status).toBe(409)
  expect((await submit({ ...input, userIds: [] })).status).toBe(400)
  const status = await exports.default.fetch(new URL(`${path}/${jobId}?limit=1`, TEST_ORIGIN),withCookie(adminCookie))
  expect(status.status).toBe(200)
  expect(await status.json()).toMatchObject({ jobId, items: [{ user_id: member.id }] })
})

it('preserves definition and instance responses through the web executor', async () => {
  const { id, version } = await deletionFixture()
  const path = '/api/admin/plan-definitions/' + id
  const get = (url: string) => call(url, adminCookie, undefined, 'GET')
  const patch = await call(path, adminCookie, { version, name: '迁移套餐' }, 'PATCH')
  expect(patch.status).toBe(200)
  const detail = await patch.json<{ plan: { id: string; version: number } }>()
  expect(detail).toEqual(await (await get(path)).json())
  expect(await (await get('/api/admin/plan-definitions?search=迁移套餐')).json()).toEqual({
    plans: [detail.plan], total: 1, limit: 50, offset: 0, hasMore: false,
  })
  expect(await (await get('/api/admin/plans/' + id)).json()).toEqual(detail)

  const assign = await call('/api/admin/users/' + member.id + '/plans', adminCookie, {
    planId: id, durationMode: 'custom', durationSeconds: 86400,
  })
  const { instance } = await assign.json<{ instance: { id: string; expires_at: number; version: number } }>()
  const instancePath = '/api/admin/user-plans/' + instance.id
  const attempt = async (url: string, method: string, input: unknown, expected: object) => {
    const response = await call(url, adminCookie, input, method)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ instance: await db.prepare('SELECT * FROM user_plans WHERE id=?').bind(instance.id).first() })
    expect(await db.prepare('SELECT * FROM user_plans WHERE id=?').bind(instance.id).first()).toMatchObject(expected)
  }
  await attempt(instancePath, 'PATCH', { version: instance.version, remark: 'fixture' }, { remark: 'fixture' })
  await attempt(instancePath + '/pause', 'POST', undefined, { status: 'paused' })
  await attempt(instancePath + '/resume', 'POST', undefined, { status: 'active' })
  await attempt(instancePath + '/renew', 'POST', { durationSeconds: 60 }, { expires_at: instance.expires_at + 60_000 })

  const users = await get(path + '/users')
  expect(users.status).toBe(200)
  const usersBody = await users.json()
  expect(usersBody).toMatchObject({ instances: [{ id: instance.id, username: 'member' }], plan: { id } })
  expect(await (await get('/api/admin/plans/' + id + '/users')).json()).toEqual(usersBody)
  const revoked = await call(instancePath, adminCookie, undefined, 'DELETE')
  expect(revoked.status).toBe(204)
  expect(await revoked.text()).toBe('')
  expect((await call(instancePath, adminCookie, undefined, 'DELETE')).status).toBe(204)
  const archived = await call('/api/admin/plans/' + id, adminCookie, { version: detail.plan.version }, 'DELETE')
  expect(archived.status).toBe(204)
  expect(await archived.text()).toBe('')
  const audits = await db.prepare(`SELECT action, json_extract(detail,'$.source') AS source
    FROM audit_logs WHERE target_id IN (?,?) AND action IN (
      'plan.definition.update','plan.definition.archive','plan.instance.patch',
      'plan.instance.pause','plan.instance.resume','plan.instance.renew','plan.instance.revoke'
    ) ORDER BY action`).bind(id, instance.id).all()
  expect(audits.results).toEqual([
    'plan.definition.archive', 'plan.definition.update', 'plan.instance.patch', 'plan.instance.pause',
    'plan.instance.renew', 'plan.instance.resume', 'plan.instance.revoke',
  ].map(action => ({ action, source: 'web' })))
})

it('preserves the batch assignment preview envelope and missing-user details', async () => {
  const { id, version } = await deletionFixture()
  const snapshotId = crypto.randomUUID()
  const duration = { value: 30, unit: 'day' }
  await db.prepare(`INSERT INTO p5_plan_snapshots (id, plan_id, definition_version, config_json, created_at)
    VALUES (?, ?, ?, ?, ?)`).bind(snapshotId, id, version, JSON.stringify({
    name: 'Snapshot fixture', groupIds: [], nodeIds: [], duration,
    quotaKind: 'unknown', quotaBytes: null, templateId: null, templateVersionId: null,
  }), Date.now()).run()
  const versions = await call(`/api/admin/plan-definitions/${id}/assignment-versions`, adminCookie, undefined, 'GET')
  expect(versions.status).toBe(200)
  expect(await versions.json()).toEqual({
    versions: [{ id: snapshotId, definition_version: version, template_version_id: null, created_at: expect.any(Number) }],
  })
  const path = '/api/admin/plan-assignments/preview'
  const input = { planId: id, templateVersionId: snapshotId, userIds: [member.id] }
  const response = await call(path, adminCookie, input)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    snapshotId, plan: { name: 'Snapshot fixture', duration },
    candidates: [{ userId: member.id, username: 'member', exclusionReason: null }],
    summary: { total: 1, eligible: 1, excluded: 0 },
  })
  expect(await errorOf(await call(path, adminCookie, { ...input, userIds: ['missing-user'] })))
    .toMatchObject({ status: 400, code: 'INVALID_INPUT', details: { userIds: ['missing-user'] } })
})
