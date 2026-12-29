import probeMigration from '../../../migrations/0084_provider_template_traffic_plans.sql?raw'
import { fixtureCredential, fixturePlan, mockCatalog } from './provider-catalog-fixtures.js'
import { createExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import accountsMigration from '../../../migrations/0081_provider_accounts.sql?raw'
import poolsMigration from '../../../migrations/0082_provider_pools.sql?raw'
import { app } from '../../../worker/app.js'
import type { Pool } from '../../../worker/providers/pools/model.js'
import { drainProviderJobs, runProviderJob, type ProviderUpstream } from '../../../worker/providers/pools/queue.js'
import { nearestRegion, quotaLimit, rankCandidates, type Candidate } from '../../../worker/providers/pools/scoring.js'
import { emptyDatabase, splitSqlStatements } from './d1.js'
import { jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers.js'

const root = '/api/admin/providers'
const accountId = 'mock-account'
const userId = 'usr_1'
const templateInput = {
  accountId, name: 'Mock template', billingMode: 'plan', slotsPerPool: 2, slotTrafficBytes: 95, slotDeviceLimit: 2,
  trafficPlanNumber: fixturePlan, candidateRegions: ['us-lax', 'jp-tokyo', 'jp-osaka'], protocolId: 'protocol', speedOptionId: 'speed',
  ipOptionId: 'ips', poolBudgetCents: 500,
}
let cookie: string
let upstream: ProviderUpstream

function request(path: string, method = 'GET', body?: unknown, key?: string, authenticated = true) {
  const headers: Record<string, string> = { origin: TEST_ORIGIN }
  if (key) headers['Idempotency-Key'] = key
  const init = body === undefined ? { method, headers } : jsonRequest(body, { method, headers })
  return app.fetch(new Request(TEST_ORIGIN + root + path, authenticated ? withCookie(cookie, init) : init), env, createExecutionContext())
}

async function payload<T>(response: Response, expected: number): Promise<T> {
  const raw = await response.text()
  expect(response.status, raw).toBe(expected)
  return JSON.parse(raw) as T
}

async function template(changes: Partial<typeof templateInput> & { planId?: string } = {}) {
  const response = await request('/templates', 'POST', {
    ...templateInput, ...changes, ...(changes.billingMode === 'payg' ? { trafficPlanNumber: null } : {}),
  })
  vi.mocked(globalThis.fetch).mockClear()
  return (await payload<{ template: { id: string } }>(response, 201)).template.id
}

async function createPool(templateId: string, key?: string) {
  return payload<{ pool: PoolView; jobId: string }>(await request(`/${accountId}/pools`, 'POST', { templateId }, key), 201)
}

async function allocate(templateId: string, changes: { userPlanInstanceId?: string; region?: string } = {}, key?: string) {
  return payload<{ slot: SlotView; jobId: string }>(await request('/slots/allocate', 'POST', { templateId, userId, ...changes }, key), 201)
}

type PoolView = { id: string; status: string; slotsUsed: number; fillRate: number; allowanceBytes: number; billingMode: string }
type SlotView = { id: string; poolId: string; status: string; region: string; networkNumber: string | null }

async function job(id: string) {
  return env.DB.prepare('SELECT status, attempts, last_error FROM provider_jobs WHERE id=?').bind(id)
    .first<{ status: string; attempts: number; last_error: string | null }>()
}

beforeEach(async () => {
  await emptyDatabase()
  await setupContractedPlansAdmin()
  await env.DB.prepare(accountsMigration).run()
  await env.DB.prepare("INSERT INTO provider_accounts (id, name, api_key_encrypted, api_key_tail, created_at) VALUES (?, 'Mock', ?, 'test', '2026-01-01')").bind(accountId, await fixtureCredential(env.DATA)).run()
  await env.DB.batch([...splitSqlStatements(poolsMigration), probeMigration].map(statement => env.DB.prepare(statement)))
  cookie = await login()
  vi.spyOn(globalThis, 'fetch').mockImplementation(mockCatalog)
  upstream = {
    createPool: vi.fn(async (pool: Pool) => ({ workspaceNumber: `workspace-${pool.id}`, allowanceBytes: pool.allowance_bytes })),
    provisionSlot: vi.fn(async () => 'network-1'),
  }
})

afterEach(() => vi.restoreAllMocks())

it('ranks by mode, region distance, fill and expiry and always picks a candidate region', () => {
  const candidate = (id: string, mode: Pool['billing_mode'], region: string, slotsUsed: number, expiryDistanceDays: number): Candidate => ({
    pool: { id, billing_mode: mode, slot_capacity: 10, status: 'active' } as Pool,
    region, slotsUsed, reservedBytes: slotsUsed * 95, expiryDistanceDays,
  })
  const sorted = rankCandidates([
    candidate('payg', 'payg', 'jp-tokyo', 9, 0),
    candidate('far', 'plan', 'us-lax', 9, 0),
    candidate('fuller-late', 'plan', 'jp-osaka', 6, 20),
    candidate('fuller-close', 'plan', 'jp-osaka', 6, 2),
    candidate('emptier', 'plan', 'jp-osaka', 2, 1),
  ], 'jp-tokyo')
  expect(sorted.map(c => c.pool.id)).toEqual(['fuller-close', 'fuller-late', 'emptier', 'far', 'payg'])
  expect(nearestRegion(['us-lax', 'jp-osaka'], 'jp-tokyo')).toBe('jp-osaka')
  expect(nearestRegion(['us-lax', 'jp-osaka'], 'opaque-region')).toBe('us-lax')
  expect(quotaLimit(199)).toBe(189)
})

it('fills subscription pools first, falls back to compatible PAYG, and records a new pool when both are full', async () => {
  const plan = await template()
  const payg = await template({ name: 'PAYG', billingMode: 'payg', slotsPerPool: 1 })
  const prepaid = await createPool(plan)
  const onDemand = await createPool(payg)
  for (let i = 0; i < 2; i++) {
    const { slot } = await allocate(plan, { region: 'jp-sapporo' })
    expect(slot).toMatchObject({ poolId: prepaid.pool.id, region: 'jp-tokyo', status: 'pending' })
  }
  expect((await allocate(plan)).slot.poolId).toBe(onDemand.pool.id)
  expect([prepaid.pool.id, onDemand.pool.id]).not.toContain((await allocate(plan)).slot.poolId)
  const list = await payload<{ pools: PoolView[] }>(await request(`/${accountId}/pools`), 200)
  expect(list.pools).toHaveLength(3)
  const detail = await payload<{ pool: PoolView; slots: SlotView[] }>(await request(`/pools/${prepaid.pool.id}`), 200)
  expect(detail.pool).toMatchObject({ slotsUsed: 2, fillRate: 1, allowanceBytes: 200 })
  expect(detail.slots).toHaveLength(2)
})

it('rejects quota above 95% despite free slots, with no partial job, slot or audit', async () => {
  const id = await template()
  const { pool } = await createPool(id)
  await env.DB.prepare('UPDATE provider_pools SET allowance_bytes=199 WHERE id=?').bind(pool.id).run()
  await allocate(id)
  const error = await payload<{ error: { code: string } }>(await request('/slots/allocate', 'POST', { templateId: id, userId }), 409)
  expect(error.error.code).toBe('PROVIDER_POOL_QUOTA_EXCEEDED')
  expect(await env.DB.prepare('SELECT count(*) AS n FROM provider_slots').first('n')).toBe(1)
  expect(await env.DB.prepare('SELECT count(*) AS n FROM provider_jobs').first('n')).toBe(2)
  expect(await env.DB.prepare("SELECT count(*) AS n FROM audit_logs WHERE target_type='provider_slot'").first('n')).toBe(1)
})

it('deduplicates concurrent writes, rejects changing the request for a key, and only queues with the default switch off', async () => {
  const id = await template()
  const [first, replay] = await Promise.all([allocate(id, {}, 'same-key'), allocate(id, {}, 'same-key')])
  expect(first).toEqual(replay)
  expect((await request('/slots/allocate', 'POST', { templateId: id, userId, region: 'jp-tokyo' }, 'same-key')).status).toBe(409)
  const [pool, same] = await Promise.all([createPool(id, 'pool-key'), createPool(id, 'pool-key')])
  expect(pool).toEqual(same)
  const resolve = vi.fn(async () => upstream)
  await drainProviderJobs(env.DB, resolve)
  await runProviderJob(env.DB, first.jobId, resolve)
  expect(resolve).not.toHaveBeenCalled()
  expect(globalThis.fetch).not.toHaveBeenCalled()
  expect(first.slot).toMatchObject({ status: 'pending', networkNumber: null })
  expect(await job(first.jobId)).toMatchObject({ status: 'queued', attempts: 0 })
  expect(await job(pool.jobId)).toMatchObject({ status: 'queued', attempts: 0 })
  expect(await env.DB.prepare('SELECT auto_provision_enabled FROM provider_accounts WHERE id=?').bind(accountId).first('auto_provision_enabled')).toBe(0)
})

it('validates ownership and deduplicates the live slot by existing user plan instance', async () => {
  const expiry = Date.now() + 86_400_000
  await env.DB.batch([
    env.DB.prepare("INSERT INTO plan_definitions (id, name, created_at, updated_at) VALUES ('plan-1', 'Mock plan', '2026-01-01', '2026-01-01')"),
    env.DB.prepare(`INSERT INTO user_plans (id, user_id, plan_id, starts_at, expires_at, status, source, created_at, updated_at)
      VALUES ('instance-1', ?, 'plan-1', ?, ?, 'active', 'redeem', '2026-01-01', '2026-01-01')`).bind(userId, Date.now(), expiry),
  ])
  const id = await template({ planId: 'plan-1' })
  const [first, second] = await Promise.all([
    allocate(id, { userPlanInstanceId: 'instance-1' }),
    allocate(id, { userPlanInstanceId: 'instance-1' }),
  ])
  expect(first).toEqual(second)
  expect(first.slot).toMatchObject({ userPlanInstanceId: 'instance-1', expiresAt: new Date(expiry).toISOString() })
  expect((await request('/slots/allocate', 'POST', { templateId: id, userId, userPlanInstanceId: 'missing' })).status).toBe(404)
})

it('runs mock jobs only after enabling and resolving credentials, rolls back failed attempts, and reuses the upstream request ID', async () => {
  const id = await template()
  const { slot, jobId } = await allocate(id)
  await payload(await request(`/${accountId}/auto-provision`, 'PUT', { enabled: true }), 200)
  await drainProviderJobs(env.DB, async () => null)
  expect(await job(jobId)).toMatchObject({ status: 'queued', attempts: 0 })
  const clock = Date.now()
  const provision = vi.mocked(upstream.provisionSlot)
  provision.mockRejectedValueOnce(new Error('fixture-sensitive-error'))
  const resolve = async () => upstream
  await drainProviderJobs(env.DB, resolve, () => clock)
  expect(await job(jobId)).toEqual({ status: 'queued', attempts: 1, last_error: 'PROVIDER_JOB_FAILED' })
  expect(await env.DB.prepare('SELECT status FROM provider_slots WHERE id=?').bind(slot.id).first('status')).toBe('pending')
  await drainProviderJobs(env.DB, resolve, () => clock + 1000)
  expect(provision).toHaveBeenCalledTimes(1)
  await Promise.all([
    runProviderJob(env.DB, jobId, resolve, () => clock + 31_000),
    runProviderJob(env.DB, jobId, resolve, () => clock + 31_000),
  ])
  expect(provision.mock.calls.map(call => call[3])).toEqual([jobId, jobId])
  expect(upstream.createPool).toHaveBeenCalledTimes(1)
  expect(await job(jobId)).toEqual({ status: 'done', attempts: 2, last_error: null })
  expect(await env.DB.prepare('SELECT status, network_number FROM provider_slots WHERE id=?').bind(slot.id).first())
    .toEqual({ status: 'active', network_number: 'network-1' })
  expect(globalThis.fetch).not.toHaveBeenCalled()

  const migrated = await payload<{ jobId: string }>(await request(`/slots/${slot.id}/migrate`, 'POST', { region: 'jp-osaka' }), 202)
  expect((await request(`/slots/${slot.id}/migrate`, 'POST', { region: 'unlisted' })).status).toBe(400)
  for (const action of ['pause', 'resume', 'release', 'rotate']) {
    expect((await request(`/slots/${slot.id}/${action}`, 'POST')).status).toBe(409)
  }
  expect(await job(migrated.jobId)).toMatchObject({ status: 'queued', attempts: 0 })
  expect(await env.DB.prepare("SELECT json_extract(payload, '$.region') AS region FROM provider_jobs WHERE id=?")
    .bind(migrated.jobId).first('region')).toBe('jp-osaka')
})

it('marks dependent jobs failed and rolls back reservations when mock pool creation exhausts retries', async () => {
  const id = await template()
  const { slot, jobId } = await allocate(id)
  await request(`/${accountId}/auto-provision`, 'PUT', { enabled: true })
  vi.mocked(upstream.createPool).mockRejectedValue(new Error('fixture-specific provider error'))
  const clock = Date.now()
  for (const offset of [0, 29_999, 31_000, 62_000, 100_000]) {
    await drainProviderJobs(env.DB, async () => upstream, () => clock + offset)
  }
  expect(upstream.createPool).toHaveBeenCalledTimes(3)
  expect(await env.DB.prepare("SELECT status,attempts FROM provider_jobs WHERE kind='create_pool'").first())
    .toEqual({ status: 'failed', attempts: 3 })
  expect(await job(jobId)).toMatchObject({ status: 'failed', attempts: 0, last_error: 'POOL_CREATION_FAILED' })
  const result = await payload<{ pool: PoolView; slots: SlotView[] }>(await request(`/pools/${slot.poolId}`), 200)
  expect(result.pool).toMatchObject({ status: 'failed', slotsUsed: 0, fillRate: 0 })
  expect(result.slots[0]).toMatchObject({ status: 'failed', networkNumber: null })
  expect(upstream.provisionSlot).not.toHaveBeenCalled()
})

it('guards admin access and records template, pool and slot mutations in the existing audit log', async () => {
  expect((await request('/templates', 'GET', undefined, undefined, false)).status).toBe(401)
  const id = await template()
  const updated = await payload<{ template: { name: string; enabled: boolean } }>(
    await request(`/templates/${id}`, 'PUT', { name: 'Updated' }), 200)
  expect(updated.template).toMatchObject({ name: 'Updated', enabled: true, planId: null })
  const { slot } = await allocate(id)
  expect((await request(`/pools/${slot.poolId}/close`, 'POST')).status).toBe(409)
  expect((await request(`/pools/${slot.poolId}/pause`, 'POST')).status).toBe(200)
  expect((await request(`/pools/${slot.poolId}/resume`, 'POST')).status).toBe(200)
  expect((await request(`/slots/${slot.id}/release`, 'POST')).status).toBe(200)
  expect((await request(`/pools/${slot.poolId}/close`, 'POST')).status).toBe(200)
  expect(await payload(await request('/usage'), 200)).toEqual({
    pools: [{ poolId: slot.poolId, fillRate: 0, usedBytes: 0, costCents: 0 }],
    slots: [{ slotId: slot.id, poolId: slot.poolId, usedBytes: 0, costCents: 0 }],
  })
  expect(await payload(await request(`/slots?status=released&poolId=${slot.poolId}`), 200)).toMatchObject({ slots: [{ id: slot.id }] })
  expect((await request(`/templates/${id}`, 'DELETE')).status).toBe(409)
  expect((await request(`/templates/${await template()}`, 'DELETE')).status).toBe(200)
  const { results } = await env.DB.prepare("SELECT action FROM audit_logs WHERE target_type LIKE 'provider_%'").all<{ action: string }>()
  expect(results.map(row => row.action)).toEqual(expect.arrayContaining([
    'post.providers.templates', 'put.providers.templates', 'delete.providers.templates', 'post.providers.pools',
    'post.providers.pools.pause', 'post.providers.pools.resume', 'post.providers.pools.close',
    'post.providers.slots.allocate', 'post.providers.slots.release',
  ]))
})

it('validates selected catalog values and preserves legacy templates during unrelated edits', async () => {
  for (const [key, value, label] of [
    ['trafficPlanNumber', 'unknown', '流量方案'], ['protocolId', 'unknown', '协议'],
    ['speedOptionId', 'unknown', '速率'], ['ipOptionId', 'disabled', '并发 IP'],
    ['candidateRegions', ['jp-tokyo', 'unknown'], '速率'],
  ] as const) {
    expect(await payload(await request('/templates', 'POST', { ...templateInput, [key]: value }), 400))
      .toMatchObject({ error: { code: 'INVALID_PROVIDER_SELECTION', message: expect.stringContaining(label) } })
  }
  expect(await env.DB.prepare('SELECT count(*) AS n FROM provider_templates').first('n')).toBe(0)
  const id = await template()
  expect(await payload(await request(`/templates/${id}`, 'PUT', { name: 'Changed' }), 200))
    .toMatchObject({ template: { trafficPlanNumber: fixturePlan, protocolId: 'protocol' } })
  expect(globalThis.fetch).not.toHaveBeenCalled()
  expect(await payload(await request(`/templates/${id}`, 'PUT', { protocolId: 'unknown' }), 400))
    .toMatchObject({ error: { message: expect.stringContaining('协议') } })
  await env.DB.batch([
    env.DB.prepare('DELETE FROM provider_template_traffic_plans WHERE template_id=?').bind(id),
    env.DB.prepare("UPDATE provider_templates SET protocol_id='legacy' WHERE id=?").bind(id),
  ])
  vi.mocked(globalThis.fetch).mockClear()
  expect(await payload(await request(`/templates/${id}`, 'PUT', { name: 'Legacy edit' }), 200))
    .toMatchObject({ template: { name: 'Legacy edit', trafficPlanNumber: null, protocolId: 'legacy' } })
  expect(globalThis.fetch).not.toHaveBeenCalled()
})
