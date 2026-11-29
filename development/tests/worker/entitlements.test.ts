import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { readBindingRevision } from '../../../worker/delivery/bindings'
import { getSubscriptionPlanSummary, operateSubscriptionPlan, savePlan, deletePlan } from '../../../worker/delivery/plans'
import { setEmailVerificationDeliverer } from '../../../worker/accounts/email'
import { putSetting, putRegistrationMode } from '../../../worker/db/settings-repository'
import { assignPlan, createDefinition, mutateInstance } from '../../../worker/plans/service'
import { jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

const NOW = '2026-01-01T00:00:00.000Z'
const fetchApi = (path: string, init: RequestInit = {}) => exports.default.fetch(`${TEST_ORIGIN}${path}`,init)
let cookie: string
beforeEach(async () => {
  await setupContractedPlansAdmin()
  cookie = await login()
})
afterEach(() => setEmailVerificationDeliverer(null))
async function makePlan(days = 30) {
  return savePlan(env.DB, { name: 'Standard', groupIds: [], durationDays: days, trafficGb: 100, speedLimitMbps: 20, deviceLimit: 3 })
}
async function operationInput() {
  return { requestId: crypto.randomUUID(), expectedRevision: await readBindingRevision(env.DB, 'usr_1') }
}
async function operate(action: 'grant' | 'renew' | 'switch' | 'revoke', planId?: string, _note = '', now?: string) {
  const { requestId, expectedRevision } = await operationInput()
  return operateSubscriptionPlan(env, 'usr_1', action, planId, '', now, 'usr_1', requestId, expectedRevision)
}
const admin = (path: string, body: unknown, method = 'POST') => fetchApi(path,withCookie(cookie,jsonRequest(body,{ method })))

describe('central entitlement decisions and operations', () => {
  it('reports none, active, exact-boundary expiry, revoked and pending', async () => {
    expect((await getSubscriptionPlanSummary(env.DB,'usr_1',NOW)).state).toBe('none')
    const plan = await makePlan(1)
    const granted = await operate('grant',plan.id,'note',NOW)
    expect(granted.current).toMatchObject({ source: 'admin',startsAt: NOW,expiresAt: '2026-01-02T00:00:00.000Z' })
    expect((await getSubscriptionPlanSummary(env.DB,'usr_1','2025-12-31T23:59:59.999Z')).state).toBe('pending')
    expect((await getSubscriptionPlanSummary(env.DB,'usr_1','2026-01-02T00:00:00.000Z')).state).toBe('expired')
    await operate('revoke',undefined,'',NOW)
    expect((await getSubscriptionPlanSummary(env.DB,'usr_1',NOW)).state).toBe('revoked')
  })
  it('stacks renewal on future expiry and on now after expiry', async () => {
    const plan = await makePlan(10)
    await operate('grant',plan.id,'',NOW)
    const first = await operate('renew',undefined,'','2026-01-05T00:00:00.000Z')
    expect(first.current?.expiresAt).toBe('2026-01-21T00:00:00.000Z')
    const second = await operate('renew',undefined,'','2026-02-01T00:00:00.000Z')
    expect(second.current?.expiresAt).toBe('2026-02-11T00:00:00.000Z')
  })
  it('serializes concurrent renewals without losing days', async () => {
    const plan = await makePlan(1)
    await operate('grant',plan.id,'',NOW)
    const { expectedRevision } = await operationInput()
    const renew = () => operateSubscriptionPlan(env, 'usr_1', 'renew', undefined, '', NOW, 'usr_1', crypto.randomUUID(), expectedRevision)
    const outcomes = await Promise.allSettled([renew(), renew()])
    expect(outcomes.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    await operate('renew', undefined, '', NOW)
    expect((await getSubscriptionPlanSummary(env.DB,'usr_1',NOW)).current?.expiresAt).toBe('2026-01-04T00:00:00.000Z')
  })
  it('switches the plan by replacing the previous binding and rejects duplicate grants', async () => {
    const plan = await makePlan()
    await operate('grant',plan.id,'',NOW)
    await expect(operate('grant',plan.id,'',NOW)).rejects.toThrow()
    const other = await makePlan(7)
    const changed = await operate('switch',other.id,'changed',NOW)
    expect(changed.current?.planId).toBe(other.id)
    const rows = await env.DB.prepare("SELECT plan_id FROM user_plans WHERE user_id=? AND status='active'").bind('usr_1').all<{ plan_id: string }>()
    expect(rows.results).toEqual([{ plan_id: other.id }])
  })
  it('disables plan operations and preserves referenced plans', async () => {
    const plan = await makePlan()
    await operate('grant',plan.id,'',NOW)
    await savePlan(env.DB,{ ...plan,enabled: false },plan.id)
    expect((await getSubscriptionPlanSummary(env.DB,'usr_1',NOW)).state).toBe('disabled')
    await expect(operate('renew',undefined,'',NOW)).rejects.toThrow()
    await expect(deletePlan(env.DB,plan.id)).rejects.toThrow()
    await operate('revoke',undefined,'',NOW)
    await expect(deletePlan(env.DB,plan.id)).rejects.toThrow()
  })
  it('validates limits, group references and empty operations', async () => {
    await expect(savePlan(env.DB,{ name: 'Bad',groupIds: [],durationDays: 0 })).rejects.toThrow()
    await expect(savePlan(env.DB,{ name: 'Bad',groupIds: ['grp_999'],durationDays: 1 })).rejects.toThrow()
    await expect(operate('renew')).rejects.toThrow()
    await expect(operate('switch','missing')).rejects.toThrow()
    await expect(operateSubscriptionPlan(env,'usr_999','grant','missing')).rejects.toThrow()
  })
})

async function deliveryFixture() {
  const source = await admin('/api/admin/catalog/sources',{ type: 'manual',name: 'Source',content: `ss://${btoa('aes-128-gcm:password')}@allowed.example.com:8388#Allowed\nhysteria2://secret@excluded.example.com:443#Excluded` })
  expect(source.status).toBe(201)
  const catalog = await (await fetchApi('/api/admin/catalog',withCookie(cookie))).json() as { nodes: Array<{ id: string; displayName: string }> }
  const ids: string[] = []
  for (const node of catalog.nodes) {
    const result = await admin('/api/admin/catalog/groups',{ name: node.displayName,sourceIds: [],includedNodeIds: [node.id],excludedNodeIds: [],nodeOrder: [] })
    expect(result.status).toBe(201)
    ids.push(((await result.json()) as { group: { id: string } }).group.id)
  }
  return ids
}
async function download(client: string) {
  const response = await fetchApi('/api/user/subscription', withCookie(cookie))
  expect(response.status).toBe(200)
  const { subscriptionUrl } = await response.json<{ subscriptionUrl: string }>()
  return fetchApi(`${new URL(subscriptionUrl).pathname}/${client}`)
}
describe('live unified subscription gating', () => {
  it('delivers plan groups and keeps empty output semantics', async () => {
    const groupIds = await deliveryFixture()
    const empty = await fetchApi('/api/user/subscription', withCookie(cookie))
    expect(empty.status).toBe(200)
    expect(await empty.json()).toMatchObject({ status: 'none', subscriptionUrl: null })
    const plan = await createDefinition(env.DB, {
      name: 'Manual authorization', description: '', enabled: true, remark: null, durationSeconds: null, nodeGroupIds: groupIds,
    }, 'usr_1')
    await assignPlan(env, 'usr_1', plan.id, { durationMode: 'permanent' }, 'usr_1')
    const response = await download('mihomo')
    expect(response.status).toBe(200)
    expect(parseYaml(await response.text()).proxies).toHaveLength(2)
    expect(await (await fetchApi('/api/user/subscription', withCookie(cookie))).json()).toMatchObject({ status: 'active', nodeCount: 2 })
  })
  it('removes expired and revoked plan nodes from delivery', async () => {
    const groupIds = await deliveryFixture()
    const plan = await createDefinition(env.DB, {
      name: 'Expiring', description: '', enabled: true, remark: null, durationSeconds: null, nodeGroupIds: groupIds,
    }, 'usr_1')
    const now = Date.now()
    const { instance } = await assignPlan(env, 'usr_1', plan.id, {
      durationMode: 'custom', startsAt: now - 10_000, expiresAt: now + 60_000,
    }, 'usr_1')
    const live = await download('mihomo')
    expect(live.status).toBe(200)
    expect(parseYaml(await live.text()).proxies).toHaveLength(2)
    await env.DB.prepare('UPDATE user_plans SET expires_at=? WHERE id=?').bind(now - 1000, instance.id).run()
    expect(await (await fetchApi('/api/user/subscription', withCookie(cookie))).json()).toMatchObject({ status: 'expired' })
    const expired = await download('mihomo')
    expect(expired.status).toBe(200)
    expect(parseYaml(await expired.text()).proxies).toHaveLength(0)
    await env.DB.prepare('UPDATE user_plans SET expires_at=? WHERE id=?').bind(now + 60_000, instance.id).run()
    const renewed = await download('mihomo')
    expect(renewed.status).toBe(200)
    expect(parseYaml(await renewed.text()).proxies).toHaveLength(2)
    await mutateInstance(env.DB, instance.id, { action: 'revoke' }, 'usr_1')
    const revoked = await download('mihomo')
    expect(revoked.status).toBe(200)
    expect(parseYaml(await revoked.text()).proxies).toHaveLength(0)
  })
})

describe('admin routes and registration trials', () => {
  it('filters enabled plan definitions and protects the management list', async () => {
    const path = '/api/admin/plan-definitions?status=enabled'
    expect((await fetchApi(path)).status).toBe(401)
    const later = await savePlan(env.DB, { name: 'Later', groupIds: [], durationDays: 30 })
    const first = await savePlan(env.DB, { name: 'First', description: 'Plan description', groupIds: [], durationDays: 7 })
    await savePlan(env.DB, { name: 'Hidden', groupIds: [], durationDays: 1, enabled: false })
    const result = await fetchApi(path, withCookie(cookie))
    expect(result.status).toBe(200)
    const { plans } = await result.json<{ plans: { id: string }[] }>()
    expect(plans.map(plan => plan.id).sort()).toEqual([first.id, later.id].sort())
    expect(plans.find(plan => plan.id === first.id)).toMatchObject({ description: 'Plan description', duration_seconds: 7 * 86400 })
    await savePlan(env.DB, { ...first, enabled: false }, first.id)
    expect(await (await fetchApi(path, withCookie(cookie))).json()).toMatchObject({ plans: [{ id: later.id }] })
  })

  it('protects plan management and supports definition and instance actions', async () => {
    const collection = '/api/admin/plan-definitions'
    expect((await fetchApi(collection)).status).toBe(401)
    const created = await admin(collection, { name: 'New plan', durationSeconds: 86400, nodeGroupIds: [] })
    expect(created.status).toBe(201)
    const { plan } = await created.json<{ plan: { id: string; version: number } }>()
    const assigned = await admin('/api/admin/users/usr_1/plans', { planId: plan.id, durationMode: 'inherit' })
    expect(assigned.status).toBe(201)
    const { instance } = await assigned.json<{ instance: { id: string; version: number } }>()
    const detail = await fetchApi('/api/admin/users/usr_1', withCookie(cookie))
    expect(await detail.json()).toMatchObject({ entitlement: {
      state: 'active', current: { id: instance.id, expiresAt: expect.any(String), plan: { name: 'New plan', durationDays: 1 } },
    } })
    const path = `/api/admin/user-plans/${instance.id}`
    expect((await admin(`${path}/renew`, { durationSeconds: 86400, version: instance.version })).status).toBe(200)
    expect((await admin(path, {}, 'DELETE')).status).toBe(204)
    expect((await admin(`${collection}/${plan.id}`, { version: plan.version }, 'DELETE')).status).toBe(204)
    expect(await (await fetchApi(`${collection}/${plan.id}`, withCookie(cookie))).json()).toMatchObject({ plan: { status: 'archived' } })
  })
  it('grants a configured trial atomically on successful registration', async () => {
    const plan = await makePlan(30)
    await putSetting(env.DB,'trial_plan_id',plan.id); await putSetting(env.DB,'trial_days',3)
    await putSetting(env.DB,'next_user_id',2); await putSetting(env.DB,'accounts_revision',1)
    await putRegistrationMode(env.DB,'open')
    let code = ''
    setEmailVerificationDeliverer(async (message) => { code = message.code })
    expect((await fetchApi('/api/register/send-code',jsonRequest({ email: 'trial@example.com' }))).status).toBe(200)
    const registration = await fetchApi('/api/register',jsonRequest({ username: 'trialuser',password: 'trial user password 123',email: 'trial@example.com',code }))
    expect(registration.status).toBe(201)
    const user = ((await registration.json()) as { user: { id: string } }).user
    const rights = await getSubscriptionPlanSummary(env.DB,user.id)
    expect(rights.current).toMatchObject({ source: 'trial',planId: plan.id })
    expect(Date.parse(rights.current!.expiresAt!) - Date.parse(rights.current!.startsAt)).toBe(3 * 86400000)
    const again = await fetchApi('/api/register',jsonRequest({ username: 'trialother',password: 'trial user password 123',email: 'trial@example.com',code }))
    expect(again.status).not.toBe(201)
    expect((await env.DB.prepare("SELECT count(*) AS count FROM user_plans WHERE user_id=?").bind(user.id).first<{ count: number }>())?.count).toBe(1)
  })
  it('disables trial when either setting is empty', async () => {
    const { trialSubscriptionStatements } = await import('../../../worker/delivery/plans')
    expect(await trialSubscriptionStatements(env,'usr_1',NOW)).toEqual([])
    const plan = await makePlan()
    await putSetting(env.DB,'trial_plan_id',plan.id)
    expect(await trialSubscriptionStatements(env,'usr_1',NOW)).toEqual([])
    await putSetting(env.DB,'trial_days',3)
    await savePlan(env.DB,{ ...plan,enabled: false },plan.id)
    expect(await trialSubscriptionStatements(env,'usr_1',NOW)).toEqual([])
  })
})
