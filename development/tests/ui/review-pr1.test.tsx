import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AdminOverview } from '../../../shared/admin-overview'
import { ApiClientError, api, peekSessionApi } from '../../../src/app/api'
import { readRegistrationConfig, registrationErrorField } from '../../../src/features/accounts/registration-api'
import { OverviewSummary } from '../../../src/features/dashboard/DashboardPage'
import { refreshHomeNotices } from '../../../src/features/user/home-notices'
import type { Notice } from '../../../src/features/notices/types'

const collectedAt = '2026-12-01T10:00:00.000Z'

function summary(sourceFailures: number | null, expiringPlans: number, refreshing = false,
  systemStatuses: AdminOverview['systemStatuses'] = []) {
  const overview: AdminOverview = {
    generatedAt: collectedAt,
    availability: 'available',
    metrics: { collectedAt, availability: 'available', enabledNodes: 0, enabledSources: 0, enabledUsers: 2, expiringPlans: 3 },
    nodeRefresh: { collectedAt, availability: 'unavailable', data: null },
    attentionItems: { collectedAt, availability: sourceFailures === null ? 'partial' : 'available', sourceFailures, expiringPlans },
    systemStatuses,
    subscriptionAccess: { collectedAt, availability: 'no_data' },
  }
  return renderToStaticMarkup(createElement(MemoryRouter, null,
    createElement(OverviewSummary, { overview, refreshing, onRetry: vi.fn() })))
}

afterEach(() => vi.unstubAllGlobals())

describe('PR 1 overview', () => {
  it.each([
    ['unconfigured', '未配置'],
    ['awaiting_delivery', '已配置尚无投递'],
    ['sent', '最近成功'],
    ['failed', '存在失败'],
    ['unavailable', '读取失败'],
  ] as const)('renders notification status %s and links to details', (notificationState, label) => {
    const html = summary(0, 0, false, [
      { id: 'notifications', state: 'no_data', availability: 'no_data', collectedAt, notificationState },
    ])
    expect(html).toContain(label)
    expect(html).toContain('/system/notifications')
  })

  it('hides empty attention and uncollected subscription access', () => {
    const html = summary(0, 0)
    expect(html).not.toContain('待处理事项')
    expect(html).not.toContain('最近订阅访问')
    expect(html).toContain('/users?expiry=plans-7d')
  })

  it('shows a first-load failure alongside a zero count', () => {
    const html = summary(null, 0)
    expect(html).toContain('暂时无法读取')
    expect(html).toContain('重试')
    expect(html).not.toContain('0 个套餐')
  })

  it('retains the prior timestamp during refresh and renders a partial refresh failure independently', () => {
    const during = summary(1, 3, true)
    expect(during).toContain(collectedAt)
    expect(during).toContain('正在刷新')
    const after = summary(null, 3)
    expect(after).toContain('暂时无法读取')
    expect(after).toContain('3 个套餐将在 24 小时内到期')
  })
})

describe('PR 1 registration', () => {
  it('locates fields by error code and treats service failures as form errors', () => {
    expect(registrationErrorField(new ApiClientError(409, 'USERNAME_TAKEN', 'Taken'), 'submit')).toBe('username')
    expect(registrationErrorField(new ApiClientError(410, 'CODE_EXPIRED', 'Expired'), 'submit')).toBe('code')
    expect(registrationErrorField(new ApiClientError(422, 'VALIDATION_FAILED', 'Invalid', {
      fieldErrors: { password: ['Too short'] },
    }), 'submit')).toBe('password')
    expect(registrationErrorField(new ApiClientError(503, 'REGISTRATION_UNAVAILABLE', '密码服务暂不可用'), 'submit')).toBeNull()
  })

  it('loads the configuration again after an unsuccessful request', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ mode: 'open' }))
    vi.stubGlobal('fetch', fetcher)
    const signal = new AbortController().signal
    await expect(readRegistrationConfig(signal)).resolves.toEqual({ mode: null })
    await expect(readRegistrationConfig(signal)).resolves.toEqual({ mode: 'open' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})

describe('PR 1 home notices', () => {
  it('retains the current account cache offline, clears it on a successful empty result and isolates accounts', async () => {
    const first = { id: 'one', role: 'user' as const }
    const second = { id: 'two', role: 'user' as const }
    const notice = { id: 1, title: '维护公告' }
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ user: first }))
      .mockResolvedValueOnce(Response.json({ notices: [notice] }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json({ notices: [] }))
      .mockResolvedValueOnce(Response.json({ notices: [notice] }))
      .mockResolvedValueOnce(Response.json({ user: second }))
      .mockRejectedValueOnce(new Error('offline')))
    await api('/api/bootstrap')
    await api('/api/notices')
    let snapshot = { notices: peekSessionApi<{ notices: Notice[] }>('/api/notices', first)?.notices, failed: false }
    const apply = (update: (previous: typeof snapshot) => typeof snapshot) => { snapshot = update(snapshot) }
    const signal = new AbortController().signal
    await refreshHomeNotices(signal, apply)
    expect(snapshot).toEqual({ notices: [notice], failed: true })
    await refreshHomeNotices(signal, apply)
    expect(snapshot).toEqual({ notices: [], failed: false })
    await api('/api/notices')
    expect(peekSessionApi('/api/notices', second)).toBeUndefined()
    await api('/api/bootstrap')
    snapshot = { notices: peekSessionApi('/api/notices', second), failed: false }
    await refreshHomeNotices(signal, apply)
    expect(snapshot).toEqual({ notices: undefined, failed: true })
  })
})
