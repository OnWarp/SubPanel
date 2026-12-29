import { fixtureCredential, fixturePlan, mockCatalog } from './provider-catalog-fixtures'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { app } from '../../../worker/app'
import { toBase64Url } from '../../../worker/platform/crypto'
import { assignPlan, changeToken, createDefinition } from '../../../worker/plans/service'
import { runProviderLifecycle } from '../../../worker/providers/lifecycle'
import { runProviderJob, type ProviderUpstream } from '../../../worker/providers/pools/queue'
import { installActivitySchema } from './d1'
import { distributionTemplate } from './distribution-fixtures'
import { addPlanMembers, createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'
import { importStaticProviderFixture, installProviderDeliverySchema, mockProviderLifecycle } from './provider-delivery-fixtures'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('redeems a region, delivers the mock network, pauses at expiry and restores the same network after renewal', async () => {
  const { DB: db } = env
  const outbound = vi.spyOn(globalThis, 'fetch').mockImplementation(mockCatalog)
  await setupContractedPlansAdmin()
  await installActivitySchema(db)
  await installProviderDeliverySchema(db)
  const accountId = 'mock-account'
  await db.prepare(`INSERT INTO provider_accounts (id,name,api_key_encrypted,api_key_tail,created_at,auto_provision_enabled)
    VALUES (?,'Mock account',?,'test',?,1)`).bind(accountId, await fixtureCredential(env.DATA), new Date().toISOString()).run()

  const bindings = {
    ...env,
    P5_REDEMPTION_FINGERPRINT_KEY: toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
    REDEMPTION_HMAC_KEYS: JSON.stringify({ active: 'v1', keys: { v1: toBase64Url(crypto.getRandomValues(new Uint8Array(32))) } }),
  }
  const call = async (path: string, init?: RequestInit) => {
    const ctx = createExecutionContext()
    const response = await app.fetch(new Request(TEST_ORIGIN + path, init), bindings, ctx)
    await waitOnExecutionContext(ctx)
    return response
  }
  const post = (path: string, cookie: string, body: object) => call(path, withCookie(cookie, jsonRequest(body)))
  const read = async <T>(response: Response, status: number) => {
    const body = await response.text()
    expect(response.status, body).toBe(status)
    return JSON.parse(body) as T
  }
  const password = 'local fixture user password'
  const makeUser = async (username: string) => {
    const { user } = await read<{ user: { id: string } }>(await createFixtureAccount(username, password), 201)
    return { id: user.id, cookie: await login(username, password) }
  }
  const admin = await login()
  const member = await makeUser('distribution-member')
  const wuyang = await makeUser('wuyang')
  const staticNodes = await importStaticProviderFixture(admin)
  const plan = (name: string, durationSeconds: number | null) =>
    createDefinition(db, { name, durationSeconds, description: '', remark: null, enabled: true }, 'usr_1')
  const mixed = await plan('Distribution', 3600)
  await addPlanMembers(mixed.id, [staticNodes[0].id])
  await read(await post('/api/admin/providers/templates', admin, { ...distributionTemplate(accountId, mixed.id), trafficPlanNumber: fixturePlan }), 201)
  outbound.mockClear()
  outbound.mockRejectedValue(new Error('Unexpected outbound fetch'))
  const staticPlan = await plan('AI订阅', null)
  await addPlanMembers(staticPlan.id, staticNodes.map(node => node.id))
  await assignPlan(bindings, wuyang.id, staticPlan.id, { durationMode: 'permanent' }, 'usr_1')

  const subscription = async (token: string) => {
    const response = await call(`/s/${token}/mihomo`)
    expect(response.status).toBe(200)
    return response.text()
  }
  const proxies = (body: string): { name: string; server: string }[] => parse(body).proxies
  const browse = async (cookie: string) => (await read<{ nodes: { id: string; name: string }[] }>(
    await call('/api/user/subscription/node-browser?limit=100', withCookie(cookie)), 200,
  )).nodes

  const { raw: staticToken } = await changeToken(bindings, wuyang.id, null, wuyang.id, 'copy')
  const staticBefore = await subscription(staticToken)
  expect(proxies(staticBefore)).toHaveLength(57)
  const staticIds = staticNodes.map(node => node.id)
  expect((await browse(wuyang.cookie)).map(node => node.id)).toEqual(staticIds)
  const expectStaticUnchanged = async () => {
    expect(await subscription(staticToken)).toBe(staticBefore)
    expect((await browse(wuyang.cookie)).map(node => node.id)).toEqual(staticIds)
  }

  const { codes: [{ code }] } = await read<{ codes: { code: string }[] }>(
    await post('/api/admin/redeem-codes', admin, { planId: mixed.id }), 201)
  const region = 'jp-osaka'
  const redeemed = await read<{ instance: { id: string; expiresAt: number }; token: string }>(
    await post('/api/me/redeem', member.cookie, { code, regionPreference: region, idempotencyKey: crypto.randomUUID() }), 201)
  expect(redeemed).toMatchObject({ status: 'provisioning', region, instance: { source: 'redeem' } })
  const { id: instanceId, expiresAt } = redeemed.instance
  const slots = async () => (await db.prepare(`SELECT id,region,status,network_number,expires_at FROM provider_slots
    WHERE user_plan_instance_id=?`).bind(instanceId).all<{
      id: string; region: string; status: string; network_number: string | null; expires_at: string
    }>()).results
  const pendingSlots = await slots()
  expect(pendingSlots).toEqual([expect.objectContaining({ region, status: 'pending', network_number: null })])
  const [allocated] = pendingSlots
  const staticProxy = proxies(await subscription(redeemed.token))
  expect(staticProxy).toMatchObject([{ name: 'Static-01', server: 'static0.example.test' }])

  const upstream = {
    createPool: vi.fn<ProviderUpstream['createPool']>().mockResolvedValue({
      workspaceNumber: 'mock-workspace', allowanceBytes: 300 * 2 ** 30,
    }),
    provisionSlot: vi.fn<ProviderUpstream['provisionSlot']>().mockResolvedValue('mock-network'),
  } satisfies ProviderUpstream
  const resolveUpstream = vi.fn<(id: string) => Promise<ProviderUpstream>>().mockResolvedValue(upstream)
  const pendingJobs = async () => (await db.prepare("SELECT id,kind FROM provider_jobs WHERE status='queued'")
    .all<{ id: string; kind: string }>()).results
  const jobs = await pendingJobs()
  expect(jobs.map(job => job.kind).sort()).toEqual(['create_pool', 'provision_slot'])
  const now = Date.now()
  for (const kind of ['create_pool', 'provision_slot']) {
    await runProviderJob(db, jobs.find(job => job.kind === kind)!.id, resolveUpstream, () => now)
  }
  expect(await pendingJobs()).toEqual([])
  expect(resolveUpstream.mock.calls).toEqual([[accountId], [accountId]])
  expect(upstream.createPool).toHaveBeenCalledOnce()
  expect(upstream.provisionSlot).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ workspace_number: 'mock-workspace' }),
    expect.objectContaining({ id: allocated.id, region }),
    { protocolId: 'protocol', speedOptionId: 'speed', ipOptionId: 'ips' }, expect.any(String))
  const activeSlot = { ...allocated, status: 'active', network_number: 'mock-network' }
  expect(await slots()).toEqual([activeSlot])

  const transport = mockProviderLifecycle()
  const target = expect.objectContaining({ accountId, slotId: allocated.id, networkNumber: 'mock-network' })
  await runProviderLifecycle(db, now, transport)
  expect(transport.nodes).toHaveBeenCalledExactlyOnceWith(target)
  const delivered = proxies(await subscription(redeemed.token))
  expect(delivered).toEqual([...staticProxy, expect.objectContaining({ name: 'Supplier 01', server: 'provider.example.test' })])
  expect((await browse(member.cookie)).map(node => node.name)).toEqual(['Static-01', 'Supplier 01'])
  await expectStaticUnchanged()

  vi.setSystemTime(expiresAt + 1)
  await runProviderLifecycle(db, Date.now(), transport)
  expect(transport.pause).toHaveBeenCalledExactlyOnceWith(target, expect.any(String))
  expect(await slots()).toEqual([{ ...activeSlot, status: 'expired' }])
  expect(proxies(await subscription(redeemed.token))).toEqual([])
  expect(await browse(member.cookie)).toEqual([])
  await expectStaticUnchanged()

  // Renewal codes require a currently active instance. The admin renewal route can extend an expired one.
  const renewal = await read<{ instance: { expires_at: number } }>(await post(
    `/api/admin/user-plans/${instanceId}/renew`, admin, { durationSeconds: 3600 }), 200)
  expect(renewal).toMatchObject({ instanceId, status: 'provisioning', region })
  expect(await slots()).toEqual([{ ...activeSlot, status: 'expired', expires_at: new Date(renewal.instance.expires_at).toISOString() }])
  expect(proxies(await subscription(redeemed.token))).toEqual(staticProxy)
  expect((await browse(member.cookie)).map(node => node.name)).toEqual(['Static-01'])
  await runProviderLifecycle(db, Date.now(), transport)
  expect(transport.resume).toHaveBeenCalledExactlyOnceWith(target, expect.any(String))
  expect(await slots()).toEqual([{ ...activeSlot, expires_at: new Date(renewal.instance.expires_at).toISOString() }])
  expect(await pendingJobs()).toEqual([])
  expect(proxies(await subscription(redeemed.token))).toEqual(delivered)
  expect((await browse(member.cookie)).map(node => node.name)).toEqual(['Static-01', 'Supplier 01'])
  await expectStaticUnchanged()
  expect(outbound).not.toHaveBeenCalled()
})
