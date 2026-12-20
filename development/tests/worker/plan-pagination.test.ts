import { app } from '../../../worker/app'
import { toBase64Url } from '../../../worker/platform/crypto'
import { generateRedeemCodes, generateRedeemInput, redeemForUser } from '../../../worker/plans/redeem'
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

const db = env.DB
const password = 'a synthetic test password'
let bindings: Env
let adminCookie: string
let member: { id: string }
let other: { id: string }

const call = (path: string, cookie?: string, body?: unknown, method = 'GET') => {
  const init = body === undefined
    ? withCookie(cookie ?? '', { method, headers: { origin: TEST_ORIGIN } })
    : jsonRequest(body, withCookie(cookie ?? '', { method }))
  return app.fetch(new Request(TEST_ORIGIN + path, cookie ? init : { method, headers: { origin: TEST_ORIGIN } }), bindings)
}
const admin = (path: string, body?: unknown, method = 'GET') => call(`/api/admin${path}`, adminCookie, body, method)
const json = async <T>(response: Response): Promise<T> => {
  expect(response.status).toBe(200)
  return response.json<T>()
}

async function createDefinition(name: string) {
  const response = await admin('/plan-definitions', { name, description: '', nodeGroupIds: [], durationSeconds: 3600, enabled: true }, 'POST')
  expect(response.status).toBe(201)
  return (await response.json<{ plan: { id: string; version: number } }>()).plan
}

async function assign(userId: string, planId: string) {
  const response = await admin(`/users/${encodeURIComponent(userId)}/plans`, { planId, durationMode: 'inherit' }, 'POST')
  expect([200, 201]).toContain(response.status)
  return (await response.json<{ instance: { id: string } }>())
}

beforeEach(async () => {
  await setupContractedPlansAdmin()
  bindings = { ...env,
    P5_REDEMPTION_FINGERPRINT_KEY: toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
    REDEMPTION_HMAC_KEYS: JSON.stringify({ active: 'v1', keys: { v1: toBase64Url(crypto.getRandomValues(new Uint8Array(32))) } }) }
  const first = await (await createFixtureAccount('member', password)).json<{ user: { id: string } }>()
  const second = await (await createFixtureAccount('other', password)).json<{ user: { id: string } }>()
  member = { id: first.user.id }
  other = { id: second.user.id }
  adminCookie = await login()
})

it('reports total, hasMore and echo pagination for the plan definition list', async () => {
  await createDefinition('套餐甲')
  await createDefinition('套餐乙')
  await createDefinition('套餐丙')

  const first = await json<{ plans: Array<{ id: string }>; total: number; limit: number; offset: number; hasMore: boolean }>(
    await admin('/plan-definitions?limit=2'))
  expect(first.plans).toHaveLength(2)
  expect(first).toMatchObject({ total: 3, limit: 2, offset: 0, hasMore: true })

  const last = await json<{ plans: Array<{ id: string }>; total: number; offset: number; hasMore: boolean }>(
    await admin('/plan-definitions?limit=2&offset=2'))
  expect(last.plans).toHaveLength(1)
  expect(last).toMatchObject({ total: 3, offset: 2, hasMore: false })

  const missing = await json<{ plans: unknown[]; total: number; hasMore: boolean }>(
    await admin(`/plan-definitions?limit=50&search=${encodeURIComponent('不存在的套餐')}`))
  expect(missing).toMatchObject({ plans: [], total: 0, hasMore: false })

  const statusFiltered = await json<{ plans: Array<{ id: string }>; total: number }>(
    await admin('/plan-definitions?limit=50&status=enabled'))
  expect(statusFiltered.total).toBe(3)
  expect(statusFiltered.plans).toHaveLength(3)
})

it('pages the plan definition users list with consistent search and status totals', async () => {
  const plan = await createDefinition('关联套餐')
  await assign(member.id, plan.id)
  await assign(other.id, plan.id)

  const page = await json<{ instances: Array<{ id: string; user_id: string }>; total: number; limit: number; offset: number; hasMore: boolean }>(
    await admin(`/plan-definitions/${encodeURIComponent(plan.id)}/users?limit=1`))
  expect(page.instances).toHaveLength(1)
  expect(page).toMatchObject({ total: 2, limit: 1, offset: 0, hasMore: true })

  const nextPage = await json<{ instances: Array<{ user_id: string }>; total: number; hasMore: boolean }>(
    await admin(`/plan-definitions/${encodeURIComponent(plan.id)}/users?limit=1&offset=1`))
  expect(nextPage.instances).toHaveLength(1)
  expect(nextPage).toMatchObject({ total: 2, hasMore: false })

  const byUser = await json<{ total: number }>(
    await admin(`/plan-definitions/${encodeURIComponent(plan.id)}/users?limit=50&search=${encodeURIComponent(member.id)}`))
  expect(byUser.total).toBe(1)

  const revoked = await json<{ total: number }>(
    await admin(`/plan-definitions/${encodeURIComponent(plan.id)}/users?limit=50&status=revoked`))
  expect(revoked.total).toBe(0)
})

it('pages the user plans list with consistent status totals', async () => {
  const first = await createDefinition('用户套餐一')
  const second = await createDefinition('用户套餐二')
  const third = await createDefinition('用户套餐三')
  const assigned = await assign(member.id, first.id)
  await assign(member.id, second.id)
  await assign(member.id, third.id)

  const page = await json<{ instances: Array<{ id: string }>; aggregate: unknown; total: number; limit: number; offset: number; hasMore: boolean }>(
    await admin(`/users/${encodeURIComponent(member.id)}/plans?limit=2`))
  expect(page.instances).toHaveLength(2)
  expect(page).toMatchObject({ total: 3, limit: 2, offset: 0, hasMore: true })

  const nextPage = await json<{ instances: unknown[]; total: number; hasMore: boolean }>(
    await admin(`/users/${encodeURIComponent(member.id)}/plans?limit=2&offset=2`))
  expect(nextPage.instances).toHaveLength(1)
  expect(nextPage).toMatchObject({ total: 3, hasMore: false })

  const revoked = await json<{ total: number }>(
    await admin(`/users/${encodeURIComponent(member.id)}/plans?limit=50&status=revoked`))
  expect(revoked.total).toBe(0)

  const revocation = await admin(`/user-plans/${encodeURIComponent(assigned.instance.id)}`, undefined, 'DELETE')
  expect(revocation.status).toBe(204)
  const afterRevoke = await json<{ total: number }>(
    await admin(`/users/${encodeURIComponent(member.id)}/plans?limit=50&status=revoked`))
  expect(afterRevoke.total).toBe(1)
})

it('pages the redeem code list with consistent filter totals', async () => {
  const plan = await createDefinition('兑换套餐')
  const issued = await generateRedeemCodes(bindings, 'usr_1', generateRedeemInput.parse({
    planId: plan.id, purpose: 'create', quantity: 5, maxUses: 1, durationMode: 'snapshot',
  }))
  expect(issued.codes).toHaveLength(5)

  const page = await json<{ codes: unknown[]; total: number; limit: number; offset: number; hasMore: boolean }>(
    await admin('/redeem-codes?limit=2'))
  expect(page.codes).toHaveLength(2)
  expect(page).toMatchObject({ total: 5, limit: 2, offset: 0, hasMore: true })

  const nextPage = await json<{ codes: unknown[]; total: number; hasMore: boolean }>(
    await admin('/redeem-codes?limit=2&offset=4'))
  expect(nextPage.codes).toHaveLength(1)
  expect(nextPage).toMatchObject({ total: 5, hasMore: false })

  const disabled = await json<{ total: number }>(
    await admin('/redeem-codes?limit=50&status=disabled'))
  expect(disabled.total).toBe(0)
})

it('pages a code redemption list with consistent purpose totals', async () => {
  const plan = await createDefinition('记录套餐')
  const issued = await generateRedeemCodes(bindings, 'usr_1', generateRedeemInput.parse({
    planId: plan.id, purpose: 'create', quantity: 1, maxUses: 3, durationMode: 'snapshot',
  }))
  const code = issued.codes[0]
  for (const user of [member.id, other.id]) {
    await redeemForUser(bindings, user, code.code, crypto.randomUUID(), undefined, 0)
  }

  const page = await json<{ redemptions: unknown[]; total: number; limit: number; offset: number; hasMore: boolean }>(
    await admin(`/redeem-codes/${encodeURIComponent(code.id)}/redemptions?limit=1`))
  expect(page.redemptions).toHaveLength(1)
  expect(page).toMatchObject({ total: 2, limit: 1, offset: 0, hasMore: true })

  const nextPage = await json<{ redemptions: unknown[]; total: number; hasMore: boolean }>(
    await admin(`/redeem-codes/${encodeURIComponent(code.id)}/redemptions?limit=1&offset=1`))
  expect(nextPage.redemptions).toHaveLength(1)
  expect(nextPage).toMatchObject({ total: 2, hasMore: false })

  const renewOnly = await json<{ total: number }>(
    await admin(`/redeem-codes/${encodeURIComponent(code.id)}/redemptions?limit=50&purpose=renew`))
  expect(renewOnly.total).toBe(0)
})
