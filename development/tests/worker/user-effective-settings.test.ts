import { env, exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { putDomainRestrictionEnabled } from '../../../worker/domains/domain-service'
import { createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

const adminPath = '/api/admin/system/user-settings'
const settingsPath = '/api/user/settings'
const nodesView = 'user_settings.nodes.default_view'
const mailEnabled = 'user_settings.user_mail_enabled'
const mailItems = 'user_settings.user_mail_items'

const call = (path: string, cookie = '', init?: RequestInit) =>
  exports.default.fetch(TEST_ORIGIN + path, withCookie(cookie, init))
const put = (cookie: string, expectedRevision: number, changes: Record<string, unknown>) =>
  call(adminPath, cookie, jsonRequest({ expectedRevision, changes }, { method: 'PUT' }))

let admin: string
let user: string
let userId: string

beforeEach(async () => {
  await setupContractedPlansAdmin()
  await putDomainRestrictionEnabled(env.DB, false)
  const created = await createFixtureAccount('reader', 'reader-test-password')
  userId = (await created.json<{ user: { id: string } }>()).user.id
  admin = await login()
  user = await login('reader', 'reader-test-password')
})

describe('GET /api/user/settings', () => {
  it('requires a signed-in user and returns only render-needed fields with defaults', async () => {
    expect((await call(settingsPath)).status).toBe(401)
    const response = await call(settingsPath, user)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toEqual({
      revision: 0,
      nodes: { defaultView: 'all' },
      mine: { userMailEnabled: false, userMailItems: [] },
    })
  })

  it('reflects the optional mail policy and rejects default-feature switches', async () => {
    expect((await put(admin, 0, {
      [mailEnabled]: true, [mailItems]: ['user_plan.redeemed', 'user_plan.expiring'],
    })).status).toBe(200)
    const body = await (await call(settingsPath, user)).json() as {
      mine: { userMailEnabled: boolean; userMailItems: string[] }
    }
    expect(body.mine).toEqual({
      userMailEnabled: true,
      userMailItems: ['user_plan.expiring', 'user_plan.redeemed'],
    })
    // Default features have no switch: the old keys are unknown settings.
    for (const key of [
      'user_settings.subscriptions.page_enabled',
      'user_settings.mine.show_subscription_summary',
      'user_settings.mine.show_redeem_entry',
      'user_settings.redeem_allowed',
      'show_app_downloads',
    ]) {
      expect((await put(admin, 1, { [key]: false })).status).toBe(400)
    }
  })

  it('reflects saved values and the document revision', async () => {
    expect((await put(admin, 0, { [nodesView]: 'subscriptions' })).status).toBe(200)
    const body = await (await call(settingsPath, user)).json() as {
      revision: number
      nodes: { defaultView: string }
    }
    expect(body.revision).toBe(1)
    expect(body.nodes).toEqual({ defaultView: 'subscriptions' })
  })
})

describe('default pages are always on', () => {
  it('keeps node and subscription APIs available despite legacy stored closures', async () => {
    for (const key of ['user_settings.nodes.page_enabled', 'user_settings.subscriptions.page_enabled']) {
      await env.DB.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES (?, 'false', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
        .bind(key, new Date().toISOString()).run()
    }
    expect((await call('/api/user/nodes', user)).status).toBe(200)
    expect((await call('/api/user/subscription', user)).status).toBe(200)
    expect((await call('/api/user/subscription/presentation', user)).status).not.toBe(403)
    const navigation = await (await call('/api/user/navigation', user)).json() as { items: string[] }
    expect(navigation.items).toContain('nodes')
    const shortcuts = await (await call('/api/me/home-shortcuts', user)).json() as { items: Array<{ target: string }> }
    expect(shortcuts.items.some(item => item.target === 'nodes')).toBe(true)
    expect(shortcuts.items.some(item => item.target === 'subscriptions')).toBe(true)
  })

  it('keeps the subscription client link working', async () => {
    const plan = await call('/api/admin/plan-definitions', admin,
      jsonRequest({ name: 'Stage3 plan', durationSeconds: 3600 }))
    expect(plan.status).toBe(201)
    const planId = (await plan.json<{ plan: { id: string } }>()).plan.id
    const assigned = await call(`/api/admin/users/${userId}/plans`, admin,
      jsonRequest({ planId, durationMode: 'inherit' }))
    expect(assigned.status).toBe(201)
    const { token } = await assigned.json<{ token: string }>()
    expect((await call(`/s/${token}/clash`)).status).toBe(200)
  })
})

describe('user mail preferences (stage4)', () => {
  const prefsPath = '/api/me/mail-preferences'

  it('requires sign-in and hides every item while the master switch is closed', async () => {
    expect((await call(prefsPath)).status).toBe(401)
    expect(await (await call(prefsPath, user)).json()).toEqual({ enabled: false, items: [] })
  })

  it('lists allowed items, saves opt-outs and retains choices for admin-closed items', async () => {
    expect((await put(admin, 0, {
      [mailEnabled]: true, [mailItems]: ['user_plan.redeemed', 'user_plan.expiring'],
    })).status).toBe(200)
    let body = await (await call(prefsPath, user)).json()
    expect(body).toEqual({
      enabled: true,
      items: [
        { key: 'user_plan.expiring', label: '套餐即将到期', subscribed: true },
        { key: 'user_plan.redeemed', label: '兑换套餐', subscribed: true },
      ],
    })
    // The user opts out of one item.
    const saved = await call(prefsPath, user, jsonRequest({ optOut: ['user_plan.expiring'] }, { method: 'PUT' }))
    expect(saved.status).toBe(200)
    body = await (await call(prefsPath, user)).json()
    expect(body.items.map((item: { key: string; subscribed: boolean }) => [item.key, item.subscribed]))
      .toEqual([['user_plan.expiring', false], ['user_plan.redeemed', true]])
    // The admin closes the item: hidden from the page, stored choice retained.
    expect((await put(admin, 1, { [mailItems]: ['user_plan.redeemed'] })).status).toBe(200)
    body = await (await call(prefsPath, user)).json()
    expect(body.items.map((item: { key: string }) => item.key)).toEqual(['user_plan.redeemed'])
    // Re-allowing resurfaces the original choice.
    expect((await put(admin, 2, { [mailItems]: ['user_plan.redeemed', 'user_plan.expiring'] })).status).toBe(200)
    body = await (await call(prefsPath, user)).json()
    expect(body.items.find((item: { key: string }) => item.key === 'user_plan.expiring')?.subscribed).toBe(false)
  })

  it('rejects opt-outs outside the allowed list', async () => {
    expect((await put(admin, 0, { [mailEnabled]: true, [mailItems]: ['user_plan.redeemed'] })).status).toBe(200)
    const response = await call(prefsPath, user, jsonRequest({ optOut: ['user_plan.revoked'] }, { method: 'PUT' }))
    expect(response.status).toBe(400)
  })
})

describe('reset-token', () => {
  const resetToken = () => call('/api/user/subscription/reset-token', user, jsonRequest({}))

  it('keeps reset-token working (default feature, no page switch)', async () => {
    const plan = await call('/api/admin/plan-definitions', admin,
      jsonRequest({ name: 'Reset-token plan', durationSeconds: 3600 }))
    expect(plan.status).toBe(201)
    const planId = (await plan.json<{ plan: { id: string } }>()).plan.id
    const assigned = await call(`/api/admin/users/${userId}/plans`, admin,
      jsonRequest({ planId, durationMode: 'inherit' }))
    expect(assigned.status).toBe(201)
    const response = await resetToken()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
  })
})
