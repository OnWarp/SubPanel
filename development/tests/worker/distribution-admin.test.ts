import probeMigration from '../../../migrations/0084_provider_template_traffic_plans.sql?raw'
import { fixtureCredential, fixturePlan, mockCatalog } from './provider-catalog-fixtures.js'
import { createExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it, vi } from 'vitest'
import accountsMigration from '../../../migrations/0081_provider_accounts.sql?raw'
import poolsMigration from '../../../migrations/0082_provider_pools.sql?raw'
import deliveryMigration from '../../../migrations/0083_provider_delivery.sql?raw'
import { app } from '../../../worker/app.js'
import { emptyDatabase, splitSqlStatements } from './d1.js'
import { createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers.js'

const accountId = 'mock-account'
const stamp = '2026-12-01T00:00:00.000Z'
let cookie: string
let memberId: string
let memberCookie: string

function call(path: string, body?: unknown, method = 'POST', auth = cookie) {
  const init = body === undefined
    ? { method, headers: { origin: TEST_ORIGIN } }
    : jsonRequest(body, { method, headers: { origin: TEST_ORIGIN } })
  return app.fetch(new Request(TEST_ORIGIN + path, withCookie(auth, init)), env, createExecutionContext())
}

async function payload<T>(response: Response, expected: number): Promise<T> {
  const raw = await response.text()
  expect(response.status, raw).toBe(expected)
  return JSON.parse(raw) as T
}

async function createPlan(durationSeconds = 30 * 86400) {
  const { plan } = await payload<{ plan: { id: string } }>(await call('/api/admin/plan-definitions', {
    name: '分发套餐', description: '', remark: null, durationSeconds, enabled: true, priceMinor: 900,
  }), 201)
  return plan.id
}

async function bindTemplate(planId: string) {
  const { template } = await payload<{ template: { id: string } }>(await call('/api/admin/providers/templates', {
    accountId, planId, name: 'Mock template', billingMode: 'plan', slotsPerPool: 2,
    slotTrafficBytes: 100 * 2 ** 30, slotDeviceLimit: 2,
    candidateRegions: ['us-lax', 'jp-tokyo', 'jp-osaka'], protocolId: 'protocol', speedOptionId: 'speed',
    ipOptionId: 'ips', trafficPlanNumber: fixturePlan, poolBudgetCents: 500,
  }), 201)
  return template.id
}

const run = (sql: string, ...args: (string | number | null)[]) => env.DB.prepare(sql).bind(...args).run()

beforeEach(async () => {
  await emptyDatabase()
  await setupContractedPlansAdmin()
  await env.DB.batch([accountsMigration, poolsMigration, deliveryMigration, probeMigration]
    .flatMap(splitSqlStatements).map(statement => env.DB.prepare(statement)))
  await run("INSERT INTO provider_accounts (id, name, api_key_encrypted, api_key_tail, created_at) VALUES (?, 'Mock', ?, 'test', '2026-01-01')", accountId, await fixtureCredential(env.DATA))
  cookie = await login()
  const created = await (await createFixtureAccount('member', 'a synthetic test password')).json<{ user: { id: string } }>()
  memberId = created.user.id
  memberCookie = await login('member', 'a synthetic test password')
  vi.spyOn(globalThis, 'fetch').mockImplementation(mockCatalog)
})

it('returns real zeroes with dataReady false and no invented supply numbers without an account', async () => {
  const planId = await createPlan()
  await run('DELETE FROM provider_accounts WHERE id=?', accountId)
  const overview = await payload<Record<string, unknown>>(await call('/api/admin/distribution/overview', undefined, 'GET'), 200)
  expect(overview).toMatchObject({
    dataReady: false, onSalePlans: 1, activeInstances: 0,
    pools: { total: 0, fillRate: 0, freeSlots: 0 },
    balanceMinor: null, monthCostMinor: 0, monthRevenueMinor: null,
    exceptions: { provision_failed: 0, quota_near_full: 0, low_balance: 0, expiring_soon: 0, pool_full: 0, key_invalid: 0 },
  })
  expect(await payload(await call('/api/admin/distribution/exceptions', undefined, 'GET'), 200)).toEqual([])
  expect(planId).toBeTruthy()
  const anonymous = await app.fetch(new Request(`${TEST_ORIGIN}/api/admin/distribution/overview`), env, createExecutionContext())
  expect(anonymous.status).toBe(401)
})

it('reports overview metrics and all six exception types from real rows', async () => {
  const planId = await createPlan(3 * 86400)
  const templateId = await bindTemplate(planId)
  const now = Date.now()
  // Expiring instance (3 days) for the member.
  await run(`INSERT INTO user_plans (id,user_id,plan_id,starts_at,expires_at,status,source,created_at,updated_at)
    VALUES ('inst-expiring',?,?,?,?,'active','admin',?,?)`,
  memberId, planId, now - 1000, now + 3 * 86400000, stamp, stamp)
  // Account: connected, balance 500 cents, pool monthly cost 4000 -> low balance.
  await run("UPDATE provider_accounts SET status='connected', balance_micro_usd=? WHERE id=?", 500 * 10000, accountId)
  await run(`INSERT INTO provider_accounts (id,name,api_key_encrypted,api_key_tail,status,last_test_message,created_at)
    VALUES ('bad-account','Bad','fixture-credential-reference','bad','failed','金钥已失效','2026-01-01')`)
  // Pool capacity 3, fully occupied: quota-full slot, normal slot, failed slot with network.
  await run(`INSERT INTO provider_pools VALUES ('pool-1',?,?, 'plan','ws-1','active',3,${300 * 2 ** 30},0,4000,'manual',NULL,NULL,?,?)`,
    accountId, templateId, stamp, stamp)
  const slot = (id: string, status: string, used: number, network: string | null) =>
    run(`INSERT INTO provider_slots VALUES (?,?,?,?,NULL,'jp-tokyo',?, ?,${100 * 2 ** 30},2,?,0,NULL,NULL,?,?)`,
      id, 'pool-1', templateId, memberId, network, status, used, stamp, stamp)
  await slot('slot-quota', 'active', 85 * 2 ** 30, 'net-1')
  await slot('slot-ok', 'active', 10 * 2 ** 30, 'net-2')
  await slot('slot-failed', 'failed', 0, 'net-3')
  await run(`INSERT INTO provider_jobs(id,kind,slot_id,pool_id,idempotency_key,status,attempts,payload,created_at,updated_at)
    VALUES ('job','provision_slot','slot-failed','pool-1','job','failed',3,'{}',?,?)`, stamp, stamp)
  // Month cost: latest snapshot per slot wins (older bigger value must not count).
  await run(`INSERT INTO provider_usage_snapshots VALUES ('snap-old','slot-quota','pool-1',0,9999,?)`, now - 3600000)
  await run(`INSERT INTO provider_usage_snapshots VALUES ('snap-new','slot-quota','pool-1',0,321,?)`, now)
  await run(`INSERT INTO provider_usage_snapshots VALUES ('snap-ok','slot-ok','pool-1',0,100,?)`, now)

  const overview = await payload<Record<string, unknown>>(await call('/api/admin/distribution/overview', undefined, 'GET'), 200)
  expect(overview).toMatchObject({
    dataReady: true, onSalePlans: 1, activeInstances: 1,
    pools: { total: 1, fillRate: 1, freeSlots: 0 },
    balanceMinor: 500, monthCostMinor: 421, monthRevenueMinor: null,
    exceptions: { provision_failed: 1, quota_near_full: 1, low_balance: 1, expiring_soon: 1, pool_full: 1, key_invalid: 1 },
  })
  const alerts = async () => (await env.DB.prepare(`SELECT n.title,n.body,u.role FROM notifications n
    JOIN users u ON u.id=n.recipient_id JOIN notification_deliveries d ON d.notification_id=n.id
    WHERE d.channel_id='inapp' AND d.status='sent' ORDER BY n.title`).all<{ title: string; body: string; role: string }>()).results
  const first = await alerts()
  expect(first.map(row => row.title).sort()).toEqual(['开通失败', '流量额度将满', '供应余额不足'].sort())
  for (const row of first) {
    expect(row.role).toBe('admin')
    expect(row.body).not.toMatch(/。$|jp-tokyo|slot-|_/)
  }
  expect(first.find(row => row.title === '流量额度将满')?.body).toContain('85%')
  const exceptions = await payload<Array<Record<string, unknown>>>(await call('/api/admin/distribution/exceptions', undefined, 'GET'), 200)
  await payload(await call('/api/admin/distribution/overview', undefined, 'GET'), 200)
  expect(await alerts()).toEqual(first)
  expect(exceptions.find(item => item.type === 'provision_failed')?.detail).toContain('已达重试上限')
  expect(exceptions.map(item => item.type).sort()).toEqual(
    ['expiring_soon', 'key_invalid', 'low_balance', 'pool_full', 'provision_failed', 'quota_near_full'])
  for (const item of exceptions) {
    expect(Object.keys(item).sort()).toEqual(['actionLabel', 'detail', 'severity', 'target', 'title', 'type'])
    expect(['critical', 'warning']).toContain(item.severity)
    expect(String(item.title).length).toBeGreaterThan(0)
    expect(String(item.detail).length).toBeGreaterThan(0)
    expect(String(item.actionLabel).length).toBeGreaterThan(0)
  }
  expect(exceptions.find(item => item.type === 'provision_failed'))
    .toMatchObject({ severity: 'critical', target: { kind: 'slot', id: 'slot-failed' }, actionLabel: '查看槽位' })
  expect(exceptions.find(item => item.type === 'expiring_soon'))
    .toMatchObject({ severity: 'warning', target: { kind: 'user', id: memberId }, actionLabel: '查看用户' })
  expect(exceptions.find(item => item.type === 'key_invalid'))
    .toMatchObject({ severity: 'critical', target: { kind: 'account', id: 'bad-account' }, actionLabel: '查看账户' })
  expect(exceptions.find(item => item.type === 'pool_full'))
    .toMatchObject({ target: { kind: 'pool', id: 'pool-1' }, actionLabel: '查看供应池' })
})

async function pendingActivation(planId: string) {
  const now = Date.now()
  const instanceId = crypto.randomUUID()
  await run(`INSERT INTO user_plans (id,user_id,plan_id,starts_at,expires_at,status,source,created_at,updated_at)
    VALUES (?,?,?,?,?,'active','redeem',?,?)`,
  instanceId, memberId, planId, now - 1000, now + 30 * 86400000, stamp, stamp)
  await run(`INSERT INTO redeem_codes (id,code_digest,digest_key_version,tail,plan_id,duration_mode,max_uses)
    VALUES (?,?,'v1','tail',?,'plan_default',1)`, `code-${instanceId}`, `digest-${instanceId}`, planId)
  await run(`INSERT INTO redemptions (id,code_id,user_id,user_plan_id,redeemed_at,request_id)
    VALUES (?,?,?,?,?,?)`, `red-${instanceId}`, `code-${instanceId}`, memberId, instanceId, stamp, `req-${instanceId}`)
  await run(`INSERT INTO p5_instance_activations (instance_id,user_id,redemption_id,deadline_at,created_at)
    VALUES (?,?,?,?,?)`, instanceId, memberId, `red-${instanceId}`, now + 3600000, now - 1000)
  return instanceId
}

it('allocates the region chosen at activation through the distribution engine', async () => {
  const planId = await createPlan()
  await bindTemplate(planId)
  await run('UPDATE provider_accounts SET auto_provision_enabled=1, balance_micro_usd=? WHERE id=?', 100 * 10000 * 100, accountId)
  const instanceId = await pendingActivation(planId)
  const activated = await payload<Record<string, unknown>>(
    await call(`/api/me/plans/${instanceId}/activate`, { idempotencyKey: crypto.randomUUID(), regionPreference: 'jp-osaka' }, 'POST', memberCookie), 200)
  expect(activated).toMatchObject({ activationStatus: 'activated' })
  const slot = await env.DB.prepare('SELECT region, status FROM provider_slots WHERE user_plan_instance_id=?')
    .bind(instanceId).first<{ region: string; status: string }>()
  expect(slot).toMatchObject({ region: 'jp-osaka', status: 'pending' })
})

it('queues a migrate task when activation chooses another region, and ignores region on static plans', async () => {
  const planId = await createPlan()
  const templateId = await bindTemplate(planId)
  await run('UPDATE provider_accounts SET auto_provision_enabled=1, balance_micro_usd=? WHERE id=?', 100 * 10000 * 100, accountId)
  const instanceId = await pendingActivation(planId)
  await run(`INSERT INTO provider_pools VALUES ('pool-1',?,?, 'plan','ws-1','active',2,${200 * 2 ** 30},0,500,'manual',NULL,NULL,?,?)`,
    accountId, templateId, stamp, stamp)
  await run(`INSERT INTO provider_slots VALUES ('slot-1','pool-1',?,?,?, 'jp-tokyo','net-1','active',${100 * 2 ** 30},2,0,0,NULL,NULL,?,?)`,
    templateId, memberId, instanceId, stamp, stamp)
  const activated = await payload<Record<string, unknown>>(
    await call(`/api/me/plans/${instanceId}/activate`, { idempotencyKey: crypto.randomUUID(), regionPreference: 'jp-osaka' }, 'POST', memberCookie), 200)
  expect(activated).toMatchObject({ activationStatus: 'activated' })
  const job = await env.DB.prepare("SELECT kind, status, payload FROM provider_jobs WHERE slot_id='slot-1'")
    .first<{ kind: string; status: string; payload: string }>()
  expect(job).toMatchObject({ kind: 'migrate_slot', status: 'queued' })
  expect(JSON.parse(job!.payload)).toMatchObject({ region: 'jp-osaka' })

  const staticPlanId = await createPlan()
  const staticInstance = await pendingActivation(staticPlanId)
  const staticActivated = await payload<Record<string, unknown>>(
    await call(`/api/me/plans/${staticInstance}/activate`, { idempotencyKey: crypto.randomUUID(), regionPreference: 'jp-osaka' }, 'POST', memberCookie), 200)
  expect(staticActivated).toMatchObject({ activationStatus: 'activated' })
  expect(await env.DB.prepare('SELECT count(*) AS n FROM provider_slots WHERE user_plan_instance_id=?')
    .bind(staticInstance).first('n')).toBe(0)
})

it('alerts on opening exceptions alone and shows exhausted pool retries', async () => {
  const templateId = await bindTemplate(await createPlan())
  await run(`INSERT INTO provider_pools VALUES ('pool-1',?,?, 'plan',NULL,'failed',2,100,0,500,'manual',NULL,NULL,?,?)`,
    accountId, templateId, stamp, stamp)
  await run(`INSERT INTO provider_jobs(id,kind,pool_id,idempotency_key,status,attempts,payload,created_at,updated_at)
    VALUES ('job','create_pool','pool-1','job','failed',3,'{}',?,?)`, stamp, stamp)
  for (let i = 0; i < 2; i++) {
    const items = await payload<{ detail: string }[]>(await call('/api/admin/distribution/exceptions', undefined, 'GET'), 200)
    expect(items[0].detail).toContain('已达重试上限')
    expect(await env.DB.prepare("SELECT count(*) FROM notifications WHERE title='供应池开通失败'").first('count(*)')).toBe(1)
  }
})
