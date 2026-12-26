import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { expiryFromDuration } from '../../../shared/subscription-duration'
import { assignPlan, createDefinition } from '../../../worker/plans/service'
import { addPlanMembers, bindFixtureTemplate, createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

beforeEach(setupContractedPlansAdmin)

const fetchApi = (path: string, init?: RequestInit) => exports.default.fetch(TEST_ORIGIN + path, init)

async function owner(name: string) {
  const password = crypto.randomUUID()
  const response = await createFixtureAccount(name, password)
  expect(response.status).toBe(201)
  const { user } = await response.json<{ user: { id: string } }>()
  return { id: user.id, cookie: await login(name, password) }
}

async function createNodeId(admin: string) {
  const content = `ss://${btoa(`aes-128-gcm:${crypto.randomUUID()}`)}@compat.example.test:8388#Compat`
  const sourceResponse = await fetchApi('/api/admin/catalog/sources', jsonRequest({
    type: 'manual', name: 'Compatibility', content,
  }, withCookie(admin)))
  expect(sourceResponse.status).toBe(201)
  const catalog = await (await fetchApi('/api/admin/catalog', withCookie(admin))).json<{ nodes: Array<{ id: string }> }>()
  return catalog.nodes[0].id
}

it('keeps the unified subscription private to its owner and administrators', async () => {
  const admin = await login()
  const alice = await owner('alice-p1')
  const bob = await owner('bob-p1')
  const nodeId = await createNodeId(admin)
  const plan = await createDefinition(env.DB, {
    name: 'Bob plan', description: '', enabled: true, remark: null, durationSeconds: null,
  }, 'usr_1')
  await addPlanMembers(plan.id, [nodeId])
  await assignPlan(env, bob.id, plan.id, { durationMode: 'permanent' }, 'usr_1')
  const account = '/api/user/subscription'
  const bobAdmin = `/api/admin/users/${bob.id}/subscription/summary`
  expect((await fetchApi(account)).status).toBe(401)
  expect(await (await fetchApi(account, withCookie(bob.cookie))).json()).toMatchObject({ status: 'active', nodeCount: 1 })
  expect(await (await fetchApi(account, withCookie(alice.cookie))).json()).toMatchObject({ status: 'none', nodeCount: 0 })
  expect((await fetchApi(bobAdmin, withCookie(alice.cookie))).status).toBe(403)
  expect((await fetchApi(bobAdmin, withCookie(admin))).status).toBe(200)
})

it('uses UTC duration boundaries', () => {
  const leapDay = Date.parse('2028-02-29T22:15:00.000Z')
  expect(expiryFromDuration(leapDay, { value: 1, unit: 'year' })).toBe(Date.parse('2029-02-28T22:15:00.000Z'))
  expect(expiryFromDuration(Date.parse('2028-01-31T22:15:00.000Z'), { value: 1, unit: 'month' })).toBe(leapDay)
  expect(expiryFromDuration(Date.parse('2026-12-31T22:15:00.000Z'), { value: 1, unit: 'week' })).toBe(Date.parse('2027-01-07T22:15:00.000Z'))

})
