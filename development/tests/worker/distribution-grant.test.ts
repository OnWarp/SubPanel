import probeMigration from '../../../migrations/0084_provider_template_traffic_plans.sql?raw'
import { fixtureCredential, fixturePlan, mockCatalog } from './provider-catalog-fixtures.js'
import { createExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it, vi } from 'vitest'
import accountsMigration from '../../../migrations/0081_provider_accounts.sql?raw'
import poolsMigration from '../../../migrations/0082_provider_pools.sql?raw'
import { app } from '../../../worker/app.js'
import { emptyDatabase, splitSqlStatements } from './d1.js'
import { createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers.js'
import { distributionTemplate } from './distribution-fixtures.js'

const accountId = 'mock-account'
let cookie: string
let memberId: string

function call(path: string, body?: unknown, method = 'POST') {
  const init = body === undefined
    ? { method, headers: { origin: TEST_ORIGIN } }
    : jsonRequest(body, { method, headers: { origin: TEST_ORIGIN } })
  return app.fetch(new Request(TEST_ORIGIN + path, withCookie(cookie, init)), env, createExecutionContext())
}

async function payload<T>(response: Response, expected: number): Promise<T> {
  const raw = await response.text()
  expect(response.status, raw).toBe(expected)
  return JSON.parse(raw) as T
}

async function createPlan(priceMinor?: number) {
  const { plan } = await payload<{ plan: { id: string } }>(await call('/api/admin/plan-definitions', {
    name: '分发套餐', description: '', remark: null, durationSeconds: 30 * 86400, enabled: true, priceMinor,
  }), 201)
  return plan.id
}

async function bindTemplate(planId: string) {
  const { template } = await payload<{ template: { id: string } }>(await call('/api/admin/providers/templates', { ...distributionTemplate(accountId, planId), trafficPlanNumber: fixturePlan }), 201)
  return template.id
}

const grant = (planId: string, regionPreference?: string) =>
  call('/api/admin/distribution/grant', { userId: memberId, planId, regionPreference, idempotencyKey: crypto.randomUUID() })

beforeEach(async () => {
  await emptyDatabase()
  await setupContractedPlansAdmin()
  await env.DB.prepare(accountsMigration).run()
  await env.DB.prepare("INSERT INTO provider_accounts (id, name, api_key_encrypted, api_key_tail, created_at) VALUES (?, 'Mock', ?, 'test', '2026-01-01')").bind(accountId, await fixtureCredential(env.DATA)).run()
  await env.DB.batch([...splitSqlStatements(poolsMigration), probeMigration].map(statement => env.DB.prepare(statement)))
  cookie = await login()
  const created = await (await createFixtureAccount('member', 'a synthetic test password')).json<{ user: { id: string } }>()
  memberId = created.user.id
  vi.spyOn(globalThis, 'fetch').mockImplementation(mockCatalog)
})

it('grants a static plan through the distribution entry and keeps the legacy assign shape', async () => {
  const planId = await createPlan()
  const result = await payload<{ instanceId: string; status: string; region: string | null; message: string }>(await grant(planId), 201)
  expect(result).toMatchObject({ status: 'active', region: null, message: '套餐已发放' })
  expect(result.instanceId).toBeTruthy()
  const legacy = await payload<{ instance: { id: string }; replayed: boolean }>(
    await call(`/api/admin/users/${memberId}/plans`, { planId, durationMode: 'inherit', idempotencyKey: crypto.randomUUID() }), 201)
  expect(legacy.instance.id).toBeTruthy()
  expect(legacy.replayed).toBe(false)
  const { plan } = await payload<{ plan: Record<string, unknown> }>(await call(`/api/admin/plan-definitions/${planId}`, undefined, 'GET'), 200)
  expect(plan).toMatchObject({ regions: [], trafficGb: null, deviceLimit: null, durationDays: 30, priceMinor: null, estimatedCostMinor: 0, marginMinor: null })
})

it('fails in plain language without creating an instance while auto provision is off or the region is invalid', async () => {
  const planId = await createPlan(900)
  await bindTemplate(planId)
  const off = await payload<{ status: string; reasonCode: string; message: string }>(await grant(planId, 'jp-tokyo'), 409)
  expect(off).toMatchObject({ status: 'failed', reasonCode: 'auto_provision_off', message: '该套餐尚未开启自动开通，请联系管理员' })
  const invalid = await payload<{ status: string; reasonCode: string; message: string }>(await grant(planId, 'xx-nowhere'), 409)
  expect(invalid).toMatchObject({ status: 'failed', reasonCode: 'invalid_region', message: '所选地区不可用，请重新选择' })
  expect(await env.DB.prepare('SELECT count(*) AS n FROM user_plans').first('n')).toBe(0)
  expect(await env.DB.prepare('SELECT count(*) AS n FROM provider_slots').first('n')).toBe(0)
})

it('allocates the chosen region, reports backend cost and margin, and renews the same slot', async () => {
  const planId = await createPlan(900)
  await bindTemplate(planId)
  await env.DB.prepare('UPDATE provider_accounts SET auto_provision_enabled=1, balance_micro_usd=? WHERE id=?')
    .bind(100 * 10000 * 100, accountId).run()
  const { plan } = await payload<{ plan: Record<string, unknown> }>(await call(`/api/admin/plan-definitions/${planId}`, undefined, 'GET'), 200)
  expect(plan).toMatchObject({
    regions: ['us-lax', 'jp-tokyo', 'jp-osaka'], trafficGb: 100, deviceLimit: 2,
    durationDays: 30, priceMinor: 900, estimatedCostMinor: 250, marginMinor: 650,
  })
  const result = await payload<{ instanceId: string; status: string; region: string; message: string }>(await grant(planId, 'jp-osaka'), 201)
  expect(result).toMatchObject({ status: 'provisioning', region: 'jp-osaka', message: '套餐正在开通' })
  const slot = await env.DB.prepare('SELECT id, region, status FROM provider_slots WHERE user_plan_instance_id=?')
    .bind(result.instanceId).first<{ id: string; region: string; status: string }>()
  expect(slot).toMatchObject({ region: 'jp-osaka', status: 'pending' })
  await env.DB.prepare("UPDATE provider_slots SET status='active' WHERE id=?").bind(slot!.id).run()
  const renewed = await payload<{ status: string; region: string; message: string }>(
    await call(`/api/admin/user-plans/${result.instanceId}/renew`, { durationSeconds: 30 * 86400 }), 200)
  expect(renewed).toMatchObject({ status: 'active', region: 'jp-osaka', message: '套餐已续期' })
  expect(await env.DB.prepare('SELECT count(*) AS n FROM provider_slots').first('n')).toBe(1)
})

it('reports low balance in plain language before creating a pool', async () => {
  const planId = await createPlan(900)
  await bindTemplate(planId)
  await env.DB.prepare('UPDATE provider_accounts SET auto_provision_enabled=1, balance_micro_usd=100 WHERE id=?').bind(accountId).run()
  const result = await payload<{ status: string; reasonCode: string; message: string }>(await grant(planId), 409)
  expect(result).toMatchObject({ status: 'failed', reasonCode: 'low_balance', message: '供应账户余额不足，请联系管理员' })
  expect(await env.DB.prepare('SELECT count(*) AS n FROM provider_pools').first('n')).toBe(0)
  expect(await env.DB.prepare('SELECT count(*) AS n FROM user_plans').first('n')).toBe(0)
})
