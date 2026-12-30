import { ToastProvider } from '../../../src/ui/Toast'
import { readFileSync } from 'node:fs'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/theme/ThemeProvider', () => ({
  useTheme: () => ({ mode: 'light', preference: 'system', setPreference: () => undefined }),
}))
import { api } from '../../../src/app/api'
import { invalidateCache } from '../../../src/app/data-cache'
import { SessionProvider } from '../../../src/app/session'
import { userSidebar } from '../../../src/app/navigation'
import { AccountPage } from '../../../src/features/accounts/AccountPage'
import { ToastProvider } from '../../../src/ui/Toast'
import { LoginPage } from '../../../src/features/accounts/LoginPage'
import { RegisterPage } from '../../../src/features/accounts/RegisterPage'
import { MyPlansPage } from '../../../src/features/plans/MyPlansPage'
import { formatTrafficGb, homeTrafficLine } from '../../../src/features/user/home-traffic'
import { MineSettingsPage } from '../../../src/features/user/MinePage'
import { UserNodesFilters, UserNodesFooter, UserNodesTable, type UserNode } from '../../../src/features/user/MyNodesPage'

function page(node: ReactNode) {
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SessionProvider, null, createElement(ToastProvider, null, node))))
}

function sectionPage(section: string) {
  const routes = createElement(Routes, null, createElement(Route, {
    path: '/me/:section',
    element: createElement(MineSettingsPage),
  }))
  return renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [`/me/${section}`] },
    createElement(SessionProvider, null, createElement(ToastProvider, null, routes)),
  ))
}

const node: UserNode = {
  id: 'nd-1',
  name: '香港 01',
  protocol: 'vmess',
  regionLabel: 'hk',
}

describe('user page presentation', () => {
  it('shows only the two fixed user entries', () => {
    expect(userSidebar.map((item) => item.label)).toEqual(['我的套餐', '节点'])
    expect(userSidebar.map((item) => item.to)).toEqual(['/me/plans', '/nodes'])
  })

  it('keeps the package workspace free of old home dashboard actions', () => {
    const html = page(createElement(MyPlansPage))
    expect(html).toContain('我的套餐')
    expect(html).toContain('正在加载套餐')
    expect(html).not.toContain('打开订阅')
    expect(html).not.toContain('服务摘要')
  })

  it('shows supply usage and leaves unknown values blank', async () => {
    expect(formatTrafficGb(0.1 + 0.2)).toBe('0.3')
    expect(homeTrafficLine({ usedGb: 12.5 })).toBeNull()
    expect(homeTrafficLine({ usedGb: 0, remainingGb: 100 })).toBe('已用 0 GB · 剩余 100 GB')
    const plansPath = '/api/me/plans?limit=20&status=all'
    const supply = { instanceId: 'supply', name: '供应用例', status: 'active', bucket: 'active', expiresAt: null }
    const staticPlan = { ...supply, instanceId: 'static', name: '静态用例' }
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ items: [supply, staticPlan], summary: { total: 2 } }))
      .mockResolvedValueOnce(Response.json([{ ...supply, planName: supply.name, region: 'sg', usedGb: 42.5, trafficGb: 200 }])))
    try {
      await api(plansPath, { cache: 'no-store' })
      await api('/api/me/distribution', { cache: 'no-store' })
      const html = page(createElement(MyPlansPage))
      expect(html).toContain('42.5 GB / 200 GB')
      expect(html).toContain('新加坡')
      expect(html).toContain('— / —')
      expect(html.match(/role="progressbar"/g)).toHaveLength(1)
    } finally {
      invalidateCache()
      vi.unstubAllGlobals()
    }
  })

  it('renders two filters, one node list, a status dot and the count footer', () => {
    const filters = renderToStaticMarkup(createElement(UserNodesFilters, {
      query: '香港',
      region: 'all',
      regionOptions: [{ id: 'hk', name: '香港' }],
      onQuery: () => undefined,
      onRegion: () => undefined,
    }))
    expect(filters).toContain('aria-label="搜索节点"')
    expect(filters).toContain('value="香港"')
    expect(filters).not.toContain('按订阅筛选')
    expect(filters).not.toContain('更多筛选')
    expect(filters).toContain('aria-label="按地区筛选"')
    expect(filters).toContain('全部')
    expect(filters).not.toContain('sp-segmented')
    expect(filters).not.toContain('sp-chip')

    const table = renderToStaticMarkup(createElement(UserNodesTable, { nodes: [node] }))
    expect(table).toContain('香港 01')
    expect(table).not.toContain('nd-1')
    expect(table).toContain('vmess')
    expect(table).toContain('upd-status-ok')
    expect(table).toContain('可用')
    expect(table).toContain('香港')
    expect(table).toContain('延迟')
    expect(table).toContain('—')
    expect(table).not.toContain('所属订阅')
    const measured = renderToStaticMarkup(createElement(UserNodesTable, { nodes: [{ ...node, latencyMs: 0 }] }))
    expect(measured).toContain('0 ms')
    expect(table).not.toContain('注销')
    expect(table).not.toContain('•••')

    const footer = renderToStaticMarkup(createElement(UserNodesFooter, { total: 21, page: 1, pageCount: 2, onPage: () => undefined }))
    expect(footer).toContain('共 21 个节点')
    expect(footer).toContain('1 / 2 页')
    expect(footer).toContain('aria-label="上一页"')
    expect(footer).toContain('disabled=""')
    expect(footer).toContain('下一页')
  })

  it('keeps every subscription action and the centered auth fields', () => {
    const subscriptions = page(createElement(MyPlansPage))
    expect(subscriptions).toContain('我的套餐')
    expect(subscriptions).toContain('正在加载套餐')
    expect(subscriptions).not.toContain('查看我的权益')
    expect(subscriptions).not.toContain('aria-label="选择订阅"')
    const source = readFileSync(new URL('../../../src/features/delivery/MySubscriptionsPage.tsx', import.meta.url), 'utf8')
    for (const action of ['重置链接', 'CopyButton', '重置订阅链接', 'SubscriptionImports', '到期时间']) expect(source).toContain(action)
    expect(source).not.toContain('选择订阅')
    expect(source).not.toContain('订阅计划')
    expect(source).not.toContain('注销')

    const login = page(createElement(LoginPage))
    expect(login).toContain('upd-auth')
    expect(login).toContain('id="login-username"')
    expect(login).toContain('id="login-password"')
    expect(login).toContain('登录')
    expect(login).not.toContain('注销')

    const open = page(createElement(RegisterPage, { initialMode: 'open' }))
    expect(open).toContain('upd-auth')
    for (const id of ['register-username', 'register-email', 'register-code', 'register-invite-code', 'register-password', 'register-confirm-password']) expect(open).toContain(`id="${id}"`)
    expect(open).toContain('发送验证码')
    expect(open).toContain('邀请码（选填）')

    const invite = page(createElement(RegisterPage, { initialMode: 'invite' }))
    expect(invite).toMatch(/<input[^>]*id="register-invite-code"[^>]*\brequired=""/)
    expect(invite).toContain('邀请码')
    expect(invite).toContain('id="register-code"')
    expect(invite).toContain('发送验证码')

    const closed = page(createElement(RegisterPage, { initialMode: 'closed' }))
    expect(closed).toContain('当前未开放注册，请联系管理员')
    expect(closed).not.toContain('id="register-username"')
  })

  it('keeps account security copy and does not add self-service deletion', () => {
    const notifications = sectionPage('notifications')
    expect(notifications).toContain('到期提醒')
    expect(notifications).toContain('到期前 7 天提醒')
    const security = sectionPage('security')
    expect(security).toContain('退出全部设备')
    expect(security).not.toContain('注销')
    expect(security).not.toContain('删除账户')
    const openSecurity = page(createElement(AccountPage, { embedded: true, initialPasswordOpen: true }))
    const passwordDialog = openSecurity.match(/<dialog\b[^>]*>[\s\S]*?<\/dialog>/)?.[0]
    expect(passwordDialog).toContain('<p>新密码 12 至 128 个字符</p>')
  })

  it('keeps settings reachable from security without restoring the old directory', () => {
    const security = sectionPage('security')
    expect(security).toContain('href="/me/plans"')
    expect(security).toContain('href="/me/notifications"')
    for (const path of ['/notices', '/kb', '/tickets', '/apps', '/me/support']) {
      expect(security).not.toContain('href="' + path + '"')
    }
  })
})
