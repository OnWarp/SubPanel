import { env, exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { putDomainRestrictionEnabled } from '../../../worker/domains/domain-service'
import { createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

const adminPath = '/api/admin/system/user-settings'
const settingsPath = '/api/user/settings'
const nodesPage = 'user_settings.nodes.page_enabled'
const nodesView = 'user_settings.nodes.default_view'
const nodesSwitch = 'user_settings.nodes.allow_view_switch'
const subsPage = 'user_settings.subscriptions.page_enabled'
const subsPerPlan = 'user_settings.subscriptions.show_per_plan'

const call = (path: string, cookie = '', init?: RequestInit) =>
  exports.default.fetch(TEST_ORIGIN + path, withCookie(cookie, init))
const put = (cookie: string, expectedRevision: number, changes: Record<string, unknown>) =>
  call(adminPath, cookie, jsonRequest({ expectedRevision, changes }, { method: 'PUT' }))
const errorCode = async (response: Response) => (await response.json() as { error: { code: string } }).error.code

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
      subscriptions: { pageEnabled: true, showAggregate: true, showPerPlan: true },
      nodes: { pageEnabled: true, defaultView: 'all', allowViewSwitch: true },
    })
  })

  it('reflects saved values and the document revision', async () => {
    expect((await put(admin, 0, {
      [nodesView]: 'subscriptions', [nodesSwitch]: false, [subsPerPlan]: false,
    })).status).toBe(200)
    const body = await (await call(settingsPath, user)).json() as {
      revision: number
      subscriptions: { showPerPlan: boolean }
      nodes: { defaultView: string; allowViewSwitch: boolean }
    }
    expect(body.revision).toBe(1)
    expect(body.subscriptions.showPerPlan).toBe(false)
    expect(body.nodes).toEqual({ pageEnabled: true, defaultView: 'subscriptions', allowViewSwitch: false })
  })
})

describe('nodes page interception (§6)', () => {
  it('refuses the user node APIs but keeps subscription reads and stored sub-config', async () => {
    expect((await put(admin, 0, { [nodesPage]: false })).status).toBe(200)

    for (const path of ['/api/user/nodes', '/api/user/nodes?page=1', '/api/user/subscription/node-browser', '/api/user/subscription/nodes']) {
      const response = await call(path, user)
      expect(response.status).toBe(403)
      expect(await errorCode(response)).toBe('USER_PAGE_DISABLED')
    }
    // The subscription page is independent of the nodes page.
    expect((await call('/api/user/subscription', user)).status).toBe(200)
    // Effective settings report the closure; stored dock config keeps the entry.
    const settings = await (await call(settingsPath, user)).json() as { nodes: { pageEnabled: boolean } }
    expect(settings.nodes.pageEnabled).toBe(false)
    const navigation = await (await call('/api/user/navigation', user)).json() as { items: string[] }
    expect(navigation.items).toContain('nodes')
    // Home shortcuts drop the entry whose page is closed.
    const shortcuts = await (await call('/api/me/home-shortcuts', user)).json() as { items: Array<{ target: string }> }
    expect(shortcuts.items.some(item => item.target === 'nodes')).toBe(false)
  })

  it('keeps the subscription client link working while the nodes page is closed', async () => {
    const plan = await call('/api/admin/plan-definitions', admin,
      jsonRequest({ name: 'Stage3 plan', nodeGroupIds: [], durationSeconds: 3600 }))
    expect(plan.status).toBe(201)
    const planId = (await plan.json<{ plan: { id: string } }>()).plan.id
    const assigned = await call(`/api/admin/users/${userId}/plans`, admin,
      jsonRequest({ planId, durationMode: 'inherit' }))
    expect(assigned.status).toBe(201)
    const { token } = await assigned.json<{ token: string }>()

    expect((await put(admin, 0, { [nodesPage]: false })).status).toBe(200)
    expect((await call(`/s/${token}/clash`)).status).toBe(200)
    // ...and also while the subscriptions page is closed: the link is not the page.
    expect((await put(admin, 1, { [subsPage]: false })).status).toBe(200)
    expect((await call(`/s/${token}/clash`)).status).toBe(200)
  })
})

describe('subscriptions page interception', () => {
  it('refuses the subscription page reads while node reads stay available', async () => {
    expect((await put(admin, 0, { [subsPage]: false })).status).toBe(200)
    for (const path of ['/api/user/subscription', '/api/user/subscription/presentation']) {
      const response = await call(path, user)
      expect(response.status).toBe(403)
      expect(await errorCode(response)).toBe('USER_PAGE_DISABLED')
    }
    // Node APIs are gated only by the nodes switch, not by the subscriptions switch.
    const nodeBrowser = await call('/api/user/subscription/node-browser', user)
    expect(nodeBrowser.status).not.toBe(403)
    if (nodeBrowser.status >= 400) expect(await errorCode(nodeBrowser)).not.toBe('USER_PAGE_DISABLED')
    expect((await call('/api/user/nodes', user)).status).toBe(200)
    const shortcuts = await (await call('/api/me/home-shortcuts', user)).json() as { items: Array<{ target: string }> }
    expect(shortcuts.items.some(item => item.target === 'subscriptions')).toBe(false)
  })
})

describe('reset-token page interception (stage3 patch)', () => {
  const resetToken = () => call('/api/user/subscription/reset-token', user, jsonRequest({}))
  const assignPlan = async () => {
    const plan = await call('/api/admin/plan-definitions', admin,
      jsonRequest({ name: 'Reset-token plan', nodeGroupIds: [], durationSeconds: 3600 }))
    expect(plan.status).toBe(201)
    const planId = (await plan.json<{ plan: { id: string } }>()).plan.id
    const assigned = await call(`/api/admin/users/${userId}/plans`, admin,
      jsonRequest({ planId, durationMode: 'inherit' }))
    expect(assigned.status).toBe(201)
  }

  it('refuses reset-token with 403 USER_PAGE_DISABLED while the subscriptions page is closed', async () => {
    expect((await put(admin, 0, { [subsPage]: false })).status).toBe(200)
    const response = await resetToken()
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('USER_PAGE_DISABLED')
  })

  it('keeps reset-token working while the subscriptions page is open', async () => {
    await assignPlan()
    const response = await resetToken()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
  })

  it('is not gated by the nodes page', async () => {
    await assignPlan()
    expect((await put(admin, 0, { [nodesPage]: false })).status).toBe(200)
    const response = await resetToken()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
  })
})
