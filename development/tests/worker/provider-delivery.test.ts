import { env, exports } from 'cloudflare:workers'
import { beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { assignPlan, createDefinition, changeToken } from '../../../worker/plans/service'
import { runProviderLifecycle } from '../../../worker/providers/lifecycle'
import { runProviderJob } from '../../../worker/providers/pools/queue'
import { addPlanMembers, createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'
import { importStaticProviderFixture, installProviderDeliverySchema, mockProviderLifecycle, providerNode } from './provider-delivery-fixtures'

const db = env.DB
const stamp = '2026-12-01T00:00:00.000Z'
const run = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).bind(...args).run()
const call = (path: string, init?: RequestInit) => exports.default.fetch(`${TEST_ORIGIN}${path}`, init)

beforeAll(async () => {
  await setupContractedPlansAdmin()
  await installProviderDeliverySchema(db)
})

beforeEach(async () => {
  await db.batch(['provider_usage_snapshots', 'provider_node_cache', 'provider_jobs', 'provider_slots', 'provider_pools',
    'provider_templates', 'provider_accounts'].map(table => db.prepare(`DELETE FROM ${table}`)))
  await run('INSERT INTO provider_accounts(id,name,api_key_encrypted,api_key_tail,created_at) VALUES(?,?,?,?,?)',
    'account', 'Mock account', 'mock-transport-only', '', stamp)
  for (const mode of ['plan','payg']) {
    await run(`INSERT INTO provider_templates VALUES(?,NULL,'account',?,?,4,1000,2,'["jp","sg"]','ss','speed','ip',1200,1,?,?)`,
      mode, mode, mode, stamp, stamp)
    await run(`INSERT INTO provider_pools VALUES(?,'account',?,?,?,'active',4,8000,0,1200,'manual',NULL,NULL,?,?)`,
      mode, mode, mode, `workspace-${mode}`, stamp, stamp)
  }
})

function slot(id: string, userId: string, instanceId: string | null, pool = 'plan', expiresAt: string | null = null) {
  return run(`INSERT INTO provider_slots VALUES(?,?,?,?,?,'jp',?,'active',1000,2,0,0,?,NULL,?,?)`,
    id, pool, pool, userId, instanceId, `network-${id}`, expiresAt, stamp, stamp)
}
const enable = () => run('UPDATE provider_accounts SET auto_provision_enabled=1')
const state = () => db.prepare("SELECT status FROM provider_slots WHERE id='supplier'").first('status')
async function instance(user: string, name: string) {
  const plan = await createDefinition(db, { name, description: '', enabled: true, remark: null, durationSeconds: null }, 'usr_1')
  const result = await assignPlan(env, user, plan.id, { durationMode: 'permanent' }, 'usr_1')
  return { plan, id: result.instance.id }
}

it('previews only saved exports for the selected Mitce account without credentials or egress', async () => {
  const admin = await login()
  await createFixtureAccount('preview-reader', 'local fixture password')
  const user = await login('preview-reader', 'local fixture password')
  const path = '/api/admin/provider-accounts/account/nodes'
  expect((await call(path)).status).toBe(401)
  expect((await call(path, withCookie(user))).status).toBe(403)

  const fetcher = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', fetcher)
  try {
    await run('INSERT INTO provider_accounts(id,name,api_key_encrypted,api_key_tail,created_at) VALUES(?,?,?,?,?)',
      'other-account', 'Other account', 'invalid-key-never-read', '', stamp)
    const preview = (target = path) => call(target, withCookie(admin))
    expect(await (await preview('/api/admin/provider-accounts/other-account/nodes')).json())
      .toEqual({ nodes: [], emptyReason: 'no-workspace' })
    expect(await (await preview()).json()).toEqual({ nodes: [], emptyReason: 'no-nodes' })
    expect((await preview('/api/admin/provider-accounts/missing/nodes')).status).toBe(404)

    await slot('preview-export', 'usr_1', null)
    await slot('preview-invalid', 'usr_1', null)
    const node = {
      ...providerNode('东京出口', 'fixture-password'),
      id: 'private-node-id',
      credentials: { password: 'fixture-password', uuid: 'fixture-uuid', privateKey: 'fixture-key' },
      tls: { secret: 'fixture-tls-secret' },
      transport: { secret: 'fixture-transport-secret' },
    }
    await run("INSERT INTO provider_node_cache VALUES('preview-export',?,?,?)", JSON.stringify([node]), 1, 'previous sync failed')
    await run("INSERT INTO provider_node_cache VALUES('preview-invalid','[{}]',1,NULL)")
    const response = await preview()
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toEqual({
      nodes: [{ displayName: '东京出口', server: 'provider.example.test', port: 8388, protocol: 'shadowsocks', regionLabel: 'jp' }],
      emptyReason: null,
    })
    await run("UPDATE provider_accounts SET workspace_count=2 WHERE id='other-account'")
    expect(await (await preview('/api/admin/provider-accounts/other-account/nodes')).json())
      .toEqual({ nodes: [], emptyReason: 'no-nodes' })
    expect(fetcher).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('merges aggregate and package delivery, skips empty slots, preserves stale and wuyang static nodes', async () => {
  const admin = await login()
  const makeUser = async (username: string) => {
    const created = await createFixtureAccount(username, 'local fixture user password')
    expect(created.status).toBe(201)
    return (await created.json<{ user: { id: string } }>()).user.id
  }
  const owner = await makeUser('provider-owner')
  const wuyang = await makeUser('wuyang')
  const ordered = await importStaticProviderFixture(admin)
  const mixed = await instance(owner, 'Mixed')
  const empty = await instance(owner, 'Empty')
  const staticOnly = await instance(wuyang, 'AI订阅')
  expect(ordered).toHaveLength(57)
  await addPlanMembers(mixed.plan.id, [ordered[0].id])
  await addPlanMembers(staticOnly.plan.id, ordered.map(item => item.id))
  await run('UPDATE plan_definitions SET outbound_rename=? WHERE id=?',
    JSON.stringify({ prefix: '{plan} · ', replacements: [{ from: '01', to: 'A' }] }), mixed.plan.id)

  const getLink = async (user: string, id: string | null = null) => (await changeToken(env, user, id, user, 'copy')).raw
  const wuyangToken = await getLink(wuyang)
  const aggregate = await getLink(owner)
  const packageToken = await getLink(owner, mixed.id)
  const get = async (token: string) => {
    const response = await call(`/s/${token}/mihomo`)
    expect(response.status).toBe(200)
    return response.text()
  }
  const staticCookie = await login('wuyang', 'local fixture user password')
  const browseStatic = async () => (await (await call('/api/user/subscription/node-browser?limit=100', withCookie(staticCookie)))
    .json<{ nodes: { id: string }[] }>()).nodes.map(item => item.id)
  const before = await browseStatic()
  expect(before).toEqual(ordered.map(item => item.id))
  const oldWuyangDelivery = await get(wuyangToken)
  await slot('supplier', owner, mixed.id)
  await slot('uncached', owner, empty.id)
  expect(parse(await get(aggregate)).proxies.map(({ name }: { name: string }) => name)).toEqual(['Mixed · Static-A'])
  await run("INSERT INTO provider_node_cache VALUES('supplier',?,?,NULL)", JSON.stringify([providerNode('Supplier 01')]), 1)
  await enable()
  const upstream = mockProviderLifecycle()
  upstream.nodes.mockRejectedValue(new Error('mock upstream unavailable'))
  await runProviderLifecycle(db, Date.now(), upstream)
  const stale = await db.prepare("SELECT fetched_at,last_error FROM provider_node_cache WHERE slot_id='supplier'").first()
  expect(stale).toEqual({ fetched_at: 1, last_error: 'PROVIDER_JOB_FAILED' })
  for (const token of [aggregate, packageToken]) {
    expect(parse(await get(token)).proxies.map(({ name }: { name: string }) => name).sort())
      .toEqual(['Mixed · Static-A', 'Mixed · Supplier A'])
  }
  expect(await get(wuyangToken)).toBe(oldWuyangDelivery)
  expect(parse(oldWuyangDelivery).proxies.map(({ name }: { name: string }) => name)).toHaveLength(57)
  expect(await browseStatic()).toEqual(before)

  const cookie = await login('provider-owner', 'local fixture user password')
  const nodesResponse = await call('/api/user/subscription/node-browser', withCookie(cookie))
  expect(nodesResponse.status).toBe(200)
  const { nodes } = await nodesResponse.json<{ nodes: Record<string, unknown>[] }>()
  expect(nodes.map(n => n.name)).toEqual(['Mixed · Static-A', 'Mixed · Supplier A'])
  expect(nodes.every(n => !('credentials' in n))).toBe(true)
  await runProviderLifecycle(db, Date.now(), upstream)
  const packagesResponse = await call('/api/me/subscriptions?view=account', withCookie(cookie))
  expect(packagesResponse.status).toBe(200)
  const { packages } = await packagesResponse.json<{ packages: { instanceId: string; providerUsage?: object }[] }>()
  expect(packages.find(p => p.instanceId === mixed.id)?.providerUsage).toMatchObject({ quotaBytes: 1000 })
})

it('pauses after expiry, resumes after renewal, releases after revocation and honors the account switch', async () => {
  const plan = await instance('usr_1', 'Lifecycle')
  const now = Date.now() + 100
  await slot('previous', 'usr_1', plan.id)
  await run("UPDATE provider_slots SET status='expired',updated_at=? WHERE id='previous'", new Date(now - 60_000).toISOString())
  await slot('supplier', 'usr_1', plan.id)
  await run('UPDATE user_plans SET expires_at=? WHERE id=?', now - 1, plan.id)
  const upstream = mockProviderLifecycle()
  await runProviderLifecycle(db, now, upstream)
  expect(await state()).toBe('active')
  expect(upstream.pause).not.toHaveBeenCalled()
  await enable()
  await runProviderLifecycle(db, now + 1, upstream)
  expect(await state()).toBe('expired')
  expect(upstream.pause).toHaveBeenCalledOnce()
  await run('UPDATE user_plans SET expires_at=? WHERE id=?', now + 86_400_000, plan.id)
  await runProviderLifecycle(db, now + 2, upstream)
  expect(await state()).toBe('active')
  expect(upstream.resume).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ slotId: 'supplier', networkNumber: 'network-supplier' }), expect.any(String))
  expect(await db.prepare("SELECT status FROM provider_slots WHERE id='previous'").first('status')).toBe('expired')
  await run('UPDATE user_plans SET status=\'revoked\' WHERE id=?', plan.id)
  await runProviderLifecycle(db, now + 3, upstream)
  expect(await state()).toBe('released')
  expect(upstream.release).toHaveBeenCalledTimes(2)
})

it('accounts for subscription occupancy and actual metered charges in snapshots and admin usage', async () => {
  await slot('supplier', 'usr_1', null)
  await slot('second', 'usr_1', null)
  await slot('metered', 'usr_1', null, 'payg')
  const now = Date.now()
  await enable()
  const upstream = mockProviderLifecycle()
  await runProviderLifecycle(db, now, upstream)
  await runProviderLifecycle(db, now + 1, upstream)
  expect(upstream.usage).toHaveBeenCalledTimes(3)
  const snapshots = await db.prepare('SELECT slot_id,used_bytes,cost_cents FROM provider_usage_snapshots ORDER BY slot_id').all()
  expect(snapshots.results).toEqual([
    { slot_id: 'metered', used_bytes: 250, cost_cents: 17 },
    { slot_id: 'second', used_bytes: 250, cost_cents: 600 },
    { slot_id: 'supplier', used_bytes: 250, cost_cents: 600 },
  ])
  const response = await call('/api/admin/providers/usage', withCookie(await login()))
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    pools: [
      { poolId: 'payg', fillRate: 0.25, usedBytes: 250, costCents: 17 },
      { poolId: 'plan', fillRate: 0.5, usedBytes: 500, costCents: 1200 },
    ],
    slots: [
      { slotId: 'metered', poolId: 'payg', usedBytes: 250, costCents: 17 },
      { slotId: 'second', poolId: 'plan', usedBytes: 250, costCents: 600 },
      { slotId: 'supplier', poolId: 'plan', usedBytes: 250, costCents: 600 },
    ],
  })
})

it('checkpoints migration before deleting the old network and refreshes cache on rotation', async () => {
  await slot('supplier', 'usr_1', null)
  await enable()
  const upstream = mockProviderLifecycle()
  const now = Date.now()
  const admin = await login()
  const migrate = () => call('/api/admin/providers/slots/supplier/migrate',
    withCookie(admin, jsonRequest({ region: 'sg' }, { headers: { 'Idempotency-Key': 'migration' } })))
  const queued = await migrate()
  expect(queued.status).toBe(202)
  const { jobId } = await queued.json<{ jobId: string }>()
  const resolveProvisioning = vi.fn(async () => null)
  await runProviderJob(db, jobId, resolveProvisioning, () => now)
  expect(resolveProvisioning).not.toHaveBeenCalled()
  upstream.release.mockRejectedValueOnce(new Error('mock cleanup failed'))
  await runProviderLifecycle(db, now, upstream)
  expect(await db.prepare("SELECT region,network_number FROM provider_slots WHERE id='supplier'").first())
    .toEqual({ region: 'sg', network_number: 'replacement' })
  await runProviderLifecycle(db, now + 1, upstream)
  expect(upstream.release).toHaveBeenCalledOnce()
  await runProviderLifecycle(db, now + 30_000, upstream)
  expect(upstream.migrate).toHaveBeenCalledOnce()
  expect(upstream.release).toHaveBeenCalledTimes(2)
  const cleanup = ['network-supplier', `${upstream.migrate.mock.calls[0][2]}:cleanup`]
  expect(upstream.release.mock.calls.map(([target, key]) => [target.networkNumber, key]))
    .toEqual([cleanup, cleanup])
  const replay = await migrate()
  expect(replay.status).toBe(200)
  expect(await replay.json()).toMatchObject({ jobId, slot: { region: 'sg', networkNumber: 'replacement' } })
  const rotate = await call('/api/admin/providers/slots/supplier/rotate', withCookie(admin, jsonRequest({})))
  expect(rotate.status).toBe(202)
  await runProviderLifecycle(db, now + 30_001, upstream)
  const cache = await db.prepare("SELECT nodes_json FROM provider_node_cache WHERE slot_id='supplier'").first<string>('nodes_json')
  expect(JSON.parse(cache!)[0].credentials.password).toBe('new-test-credential')
})

it('scopes distribution, deduplicates both inbox reminders and gates migration before queueing', async () => {
  const cookie = await login()
  const mine = await instance('usr_1','分区体验')
  const other = await createFixtureAccount('other-region','local fixture user password')
  const foreign = await instance((await other.json<{user:{id:string}}>()).user.id,'其他套餐')
  const expiry = Date.now()+86400000
  await run('UPDATE user_plans SET expires_at=? WHERE id=?',expiry,mine.id)
  await slot('regional','usr_1',mine.id)
  await run("UPDATE provider_slots SET used_bytes=850 WHERE id='regional'")
  const path = '/api/me/distribution'
  const list = async () => (await call(path,withCookie(cookie))).json()
  const product = { instanceId: mine.id,planName:'分区体验',region:'jp',trafficGb:1000/2**30,usedGb:850/2**30,
    deviceLimit:2,expiresAt:expiry,status:'active',regions:['jp','sg'] }
  expect(await list()).toContainEqual(product)
  expect(await list()).not.toContainEqual(expect.objectContaining({instanceId:foreign.id}))
  const inbox = await (await call('/api/me/notifications/inbox',withCookie(cookie))).json<{items:{body:string}[]}>()
  expect(inbox.items.filter(item => item.body.includes('分区体验')).map(item => item.body).sort())
    .toEqual(['分区体验 将在 1 天内到期，请及时续期','分区体验 本期流量已使用 85%，请留意剩余流量'].sort())
  const move = (id:string,region:string) => call(`${path}/${id}/region`,withCookie(cookie,jsonRequest({region})))
  expect((await move(foreign.id,'sg')).status).toBe(404)
  expect(await (await move(mine.id,'xx')).json()).toMatchObject({reasonCode:'invalid_region'})
  expect(await (await move(mine.id,'sg')).json()).toMatchObject({reasonCode:'auto_provision_off',message:expect.stringContaining('联系管理员')})
  expect(await db.prepare('SELECT id FROM provider_jobs').first()).toBeNull()
  await enable()
  await run("UPDATE provider_pools SET status='exhausted'")
  expect(await (await move(mine.id,'sg')).json()).toMatchObject({reasonCode:'no_stock'})
  await run("UPDATE provider_pools SET status='active'")
  expect((await move(mine.id,'sg')).status).toBe(202)
  expect((await move(mine.id,'sg')).status).toBe(409)
  expect(await db.prepare('SELECT kind,status FROM provider_jobs').first()).toEqual({kind:'migrate_slot',status:'queued'})
})

it('backs off lifecycle failures and stops after three attempts even after lease expiry', async () => {
  const plan = await instance('usr_1', 'Retry')
  const now = Date.now() + 100
  await slot('supplier', 'usr_1', plan.id)
  await run('UPDATE user_plans SET expires_at=? WHERE id=?', now - 1, plan.id)
  await enable()
  const upstream = mockProviderLifecycle()
  upstream.pause.mockRejectedValue(new Error('offline'))
  for (const offset of [0, 29_999]) await runProviderLifecycle(db, now + offset, upstream)
  expect(upstream.pause).toHaveBeenCalledOnce()
  for (const offset of [30_000, 60_000, 90_000]) await runProviderLifecycle(db, now + offset, upstream)
  const job = () => db.prepare("SELECT status,attempts FROM provider_jobs WHERE kind='pause_slot'").first()
  expect(await job()).toEqual({ status: 'failed', attempts: 3 })
  await run("UPDATE provider_jobs SET status='running' WHERE kind='pause_slot'")
  await runProviderLifecycle(db, now + 400_000, upstream)
  expect(await job()).toEqual({ status: 'failed', attempts: 3 })
  expect(upstream.pause).toHaveBeenCalledTimes(3)
})
