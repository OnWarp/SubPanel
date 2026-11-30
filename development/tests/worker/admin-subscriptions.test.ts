import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { createDeliveryFixturePlan, createFixtureAccount, enableD1Modules, login, resetData, setupAdmin, TEST_ORIGIN, withCookie } from './helpers'

const path = '/api/admin/subscriptions'
const now = '2026-07-23T00:00:00.000Z'
const request = (query = '', init?: RequestInit) => exports.default.fetch(`${TEST_ORIGIN}${path}${query}`, init)

beforeEach(async () => {
  await resetData()
  await enableD1Modules()
  await setupAdmin()
})

it('returns an empty subscription list for an empty Delivery database', async () => {
  await createDeliveryFixturePlan([])
  const response = await request('', withCookie(await login()))
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ subscriptions: [] })
})

it('returns the requested slice, total, and pagination defaults and cap', async () => {
  const plan = await createDeliveryFixturePlan([])
  await env.DB.batch([1, 2, 3].map(index => env.DB.prepare(
    `INSERT INTO delivery_subscriptions (
      id, user_id, name, token_hash, token_prefix, encrypted_token, enabled, default_client,
      revision, starts_at, expires_at, created_at, updated_at, plan_id, traffic_gb, speed_limit_mbps, device_limit
    ) VALUES (?, NULL, ?, ?, 'tokpref1', '{}', 1, 'mihomo', 1, NULL, NULL, ?, ?, ?, 5, 10, 2)`,
  ).bind(`sub_${index}`, `Subscription ${index}`, String(index).repeat(43), now, now, plan.id)))
  const init = withCookie(await login())
  const expected = {
    id: 'sub_2', userId: null, name: 'Subscription 2', groupIds: [], tokenPrefix: 'tokpref1',
    enabled: true, defaultClient: 'mihomo', revision: 1, startsAt: null, expiresAt: null,
    createdAt: now, updatedAt: now, planId: plan.id, planName: plan.name, planState: 'active',
    trafficGb: 5, speedLimitMbps: 10, deviceLimit: 2, directNodeCount: 0,
  }

  const response = await request('?page=2&pageSize=1', init)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ subscriptions: [expected], total: 3, page: 2, pageSize: 1 })
  const all = await (await request('', init)).json<{ subscriptions: { id: string }[] }>()
  expect(all).toEqual({ subscriptions: [
    { ...expected, id: 'sub_1', name: 'Subscription 1' }, expected,
    { ...expected, id: 'sub_3', name: 'Subscription 3' },
  ] })
  expect(await (await request('?page=1', init)).json()).toEqual({ ...all, total: 3, page: 1, pageSize: 20 })
  expect(await (await request('?pageSize=150', init)).json()).toEqual({ ...all, total: 3, page: 1, pageSize: 100 })
})

it('returns 401 for a logged-out request', async () => {
  expect((await request()).status).toBe(401)
})

it('returns 403 for a signed-in non-admin', async () => {
  const username = 'member'
  const password = 'test member password'
  await createFixtureAccount(username, password)
  expect((await request('', withCookie(await login(username, password)))).status).toBe(403)
})
