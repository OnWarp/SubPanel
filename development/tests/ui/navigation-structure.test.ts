import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OperationsActions, OperationsFooter } from '../../../src/features/admin/OperationsCard'
import { AppRouter } from '../../../src/app/router'
import { adminDomainForPath, matchesSectionTab, navigationActive, userSidebar } from '../../../src/app/navigation'
import { ToastProvider } from '../../../src/ui/Toast'

const session = vi.hoisted(() => ({ role: 'admin', mobile: false }))
vi.mock('../../../src/app/session', () => ({
  useSession: () => ({ initialized: true, loading: false, user: { id: 'usr_1', username: 'test', role: session.role }, logout: async () => undefined }),
}))
vi.mock('../../../src/app/layout', () => ({ useMobileViewport: () => session.mobile, useTabletSidebar: () => false }))
vi.mock('../../../src/theme/ThemeProvider', () => ({
  useTheme: () => ({ mode: 'light', preference: 'system', setPreference: () => undefined }),
}))
vi.mock('../../../src/ui/PageHeader', () => ({
  PageHeader: ({ title, actions, leading, trailing, navigation }: { title: string; actions?: ReactNode; leading?: ReactNode; trailing?: ReactNode; navigation?: ReactNode }) => createElement('header', null, leading, createElement('h1', null, title), actions, trailing, navigation),
}))
vi.mock('react-router-dom', async importOriginal => {
  const actual = await importOriginal<typeof import('react-router-dom')>()
  return { ...actual, Navigate: ({ to, replace }: { to: string | { pathname: string; search?: string }; replace?: boolean }) =>
    createElement('span', { 'data-redirect': typeof to === 'string' ? to : actual.createPath(to), 'data-replace': replace }) }
})
afterEach(() => vi.unstubAllGlobals())

function render(path: string, role = 'admin', mobile = false) {
  vi.stubGlobal('document', { hidden: false })
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'subpanel:user-navigation:usr_1'
    ? JSON.stringify({ items: ['home', 'subscriptions', 'nodes', 'me'] }) : null })
  session.role = role
  session.mobile = mobile
  const router = createMemoryRouter([
    { path: '*', element: createElement(ToastProvider, null, createElement(AppRouter)) },
  ], { initialEntries: [path] })
  return renderToStaticMarkup(createElement(RouterProvider, { router }))
}
function nav(html: string, label: string) {
  return html.match(new RegExp(`<nav[^>]*aria-label="${label}"[^>]*>([\\s\\S]*?)</nav>`))?.[1] ?? ''
}
function links(html: string) { return [...html.matchAll(/href="([^"]*)"/g)].map(match => match[1]) }
const drawerNav = (html: string) => nav(html.match(/<dialog[^>]*admin-drawer[\s\S]*?<\/dialog>/)?.[0] ?? '', '主导航')
const destinations = ['/dashboard', '/plans', '/users', '/operations/providers', '/system/registration']
const labels = ['概览', '套餐', '用户', '上游', '设置']

describe('navigation ownership and route compatibility', () => {
  it('renders the same five destinations in order on desktop and mobile', () => {
    const sidebar = nav(render('/invites'), '主导航')
    const mobile = drawerNav(render('/invites', 'admin', true))
    expect(links(sidebar)).toEqual(destinations)
    expect(links(mobile)).toEqual(destinations)
    expect(sidebar.match(/aria-label="([^"]+)"/g)).toEqual(labels.map(label => `aria-label="${label}"`))
    expect([...mobile.matchAll(/<span>([^<]*)<\/span>/g)].map(match => match[1])).toEqual(labels)
    expect(mobile).toMatch(/<a(?=[^>]*href="\/users")(?=[^>]*aria-current="location")/)
  })

  it.each([
    ['系统设置导航', '/system/registration', ['/system/registration', '/system/mail', '/system/site', '/system/user-settings', '/system/agent']],
  ] as const)('keeps %s visible across its routes and highlights the current tab', (label, owner, paths) => {
    for (const path of paths) {
      const tabs = nav(render(path), label)
      expect(links(tabs)).toEqual(paths)
      expect(tabs.match(/aria-current="page"/g)).toHaveLength(1)
      expect(tabs).toMatch(new RegExp(`<a(?=[^>]*href="${path}")(?=[^>]*aria-current="page")`))
      expect(adminDomainForPath(path)?.to).toBe(owner)
    }
  })

  it.each([
    ['套餐管理导航', '/plans', ['/plans']],
    ['用户管理子页', '/users', ['/users', '/invites', '/users/recycle-bin', '/delivery/tickets']],
  ] as const)('keeps %s routes under their domain without a tab row', (label, owner, paths) => {
    for (const path of paths) {
      expect(nav(render(path), label)).toBe('')
      expect(adminDomainForPath(path)?.to).toBe(owner)
    }
  })

  it('keeps the directory closed by default and links every settings destination', () => {
    const html = render('/system/registration')
    expect(html).toContain('aria-haspopup="dialog">更多</button>')
    expect(html).toMatch(/<dialog(?![^>]* open)[^>]*admin-settings-more/)
    const directory = nav(html, '更多设置')
    expect([...directory.matchAll(/<h2>([^<]*)<\/h2>/g)].map(match => match[1])).toEqual(['节点', '内容与分发', '记录与通知'])
    expect(links(directory)).toEqual([
      '/catalog/nodes', '/operations/notices', '/kb/manage', '/catalog/apps',
      '/operations/distribution', '/notifications', '/activity-events', '/audit-logs',
    ])
  })

  it.each([
    '/catalog/nodes', '/operations/notices', '/kb/manage', '/catalog/apps',
    '/operations/distribution', '/notifications', '/notifications/deliveries', '/activity-events',
    '/activity-events/event_1', '/audit-logs',
  ])('keeps %s reachable and highlights settings in both shells', path => {
    const html = render(path)
    expect(html).toContain('workspace-content')
    expect(html).not.toContain('data-redirect')
    expect(adminDomainForPath(path)?.to).toBe('/system/registration')
    const active = /<a(?=[^>]*href="\/system\/registration")(?=[^>]*aria-current="location")/
    expect(nav(html, '主导航')).toMatch(active)
    expect(drawerNav(render(path, 'admin', true))).toMatch(active)
  })

  it.each([
    ['', 'Mitce'],
    ['?view=mitce&tab=account&focus=example', 'Mitce'],
    ['?view=sources&status=error', '远程订阅'],
    ['?view=unknown', 'Mitce'],
    ['?status=error#subscription-sources', '远程订阅'],
  ])('selects the upstream panel for %s', (suffix, label) => {
    const html = render('/operations/providers' + suffix)
    expect(html).toContain('<h1>上游</h1>')
    expect(html).toContain('aria-label="上游标签页"')
    expect(html).toContain(`aria-pressed="true">${label}</button>`)
    expect(html).toContain('id="subscription-sources"')
    expect(html).not.toContain('>订阅来源</h2>')
    expect(html).not.toContain('>Mitce</h2>')
    expect(nav(html, '主导航')).toMatch(/<a(?=[^>]*href="\/operations\/providers")(?=[^>]*aria-current="page")/)
    expect(adminDomainForPath('/operations/providers/account_1')?.to).toBe('/operations/providers')
  })

  it('matches detail tabs without highlighting the users tab on the recycle bin', () => {
    for (const [path, owner] of [
      ['/plans/plan_1', '/plans'], ['/users/user_1', '/users'], ['/delivery/tickets/ticket_1', '/users'],
    ] as const) {
      expect(adminDomainForPath(path)?.to).toBe(owner)
      const tab = adminDomainForPath(path)?.section?.tabs.find(tab => matchesSectionTab(tab, path))
      expect(tab?.includeChildren).toBe(true)
      expect(drawerNav(render(path, 'admin', true))).toMatch(new RegExp(`<a(?=[^>]*href="${owner}")(?=[^>]*aria-current="location")`))
    }
    for (const path of ['/users/recycle-bin', '/users/recycle-bin/']) {
      expect(adminDomainForPath(path)?.section?.tabs.filter(tab => matchesSectionTab(tab, path)).map(tab => tab.to))
        .toEqual(['/users/recycle-bin'])
    }
  })

  it.each([
    ['/notifications', false],
    ['/notifications/deliveries', false],
    ['/notifications/policies', true],
    ['/notifications/channels', true],
    ['/notifications/templates', true],
  ])('keeps %s in the notification domain with URL-driven settings', (path, settingsOpen) => {
    const html = render(path)
    expect(adminDomainForPath(path)?.to).toBe('/system/registration')
    expect(nav(html, '主导航')).toMatch(/<a(?=[^>]*href="\/system\/registration")(?=[^>]*aria-current="location")/)
    expect(html).toContain('<h1>通知中心</h1>')
    expect(html).toContain('正在加载投递记录')
    expect(html).toContain(`aria-expanded="${settingsOpen}"`)
    expect(nav(html, '通知中心导航')).toBe('')
    expect(Boolean(nav(html, '通知设置分区'))).toBe(settingsOpen)
    if (settingsOpen) expect(nav(html, '通知设置分区')).toMatch(new RegExp(`<a(?=[^>]*href="${path}")(?=[^>]*aria-current="page")`))
  })

  it('keeps settings tab queries on navigation', () => {
    expect(nav(render('/invites/?keep=1'), '用户管理子页')).toBe('')
    expect(links(nav(render('/system/mail?keep=1'), '系统设置导航'))).toContain('/system/user-settings?keep=1')
  })
  it.each([
    ['/dashboard', '管理员总览'], ['/catalog/nodes', '节点'], ['/operations/providers', '远程订阅'], ['/plans', '套餐'], ['/users/usr_2', '用户详情'],
    ['/delivery/tickets', '工单'], ['/delivery/tickets/tkt_1', '工单'], ['/kb/manage', '知识库'],
    ['/catalog/apps', '客户端下载'], ['/operations/notices', '公告'], ['/audit-logs', '审计日志'], ['/account', '账户安全'],
  ])('keeps administrator route %s reachable', (path, marker) => {
    const html = render(path)
    expect(html).toContain('workspace-content')
    expect(html).toContain(marker)
  })
  it.each([
    ['registration', '正在加载注册设置'], ['mail', '邮件模板'],
    ['site', '面板域名'], ['user-settings', '用户端设置'],
  ])('renders only the %s settings subpage on direct entry', (section, marker) => {
    const html = render(`/system/${section}`)
    expect(html).toContain(marker)
    expect(html).not.toContain('sys-app-downloads-title')
  })
  it.each([
    ['/system', '/system/registration'],
    ['/admin?keep=1#tab', '/dashboard?keep=1#tab'],
    ['/catalog/sources?q=remote&status=error', '/operations/providers?q=remote&status=error&view=sources'],
    ['/catalog/sources?view=mitce&q=remote', '/operations/providers?view=sources&q=remote'],
    ['/catalog?keep=1#tab', '/catalog/nodes?keep=1#tab'],
    ['/operations?keep=1#tab', '/operations/providers?keep=1#tab'],
    ['/delivery/templates?keep=1#tab', '/plans?keep=1#tab'],
    ['/system/status?keep=1#tab', '/dashboard?keep=1#tab'],
    ['/system?section=domain&keep=1#tab', '/operations/distribution?keep=1#tab'],
    ['/system?keep=1#tab', '/system/registration?keep=1#tab'],
    ['/system/distribution?domainKind=panel&keep=1#tab', '/system/site?keep=1&siteTab=domains#tab'],
    ['/system/user-navigation?keep=1', '/system/user-settings?keep=1'],
    ['/delivery/redemptions', '/users?panel=codes'],
    ['/system/user-settings?tab=home-shortcuts&keep=1', '/system/user-settings?keep=1#user-settings-home'],
    ['/system#mail', '/system/mail'],
    ['/system/notifications', '/notifications/deliveries'],
    ['/delivery/templates', '/plans'],
    ['/system?section=admin-mail&keep=1', '/system/mail?keep=1'],
    ['/system?tab=domain&subscription=sub_1', '/operations/distribution?subscription=sub_1'],
    ['/system?section=app-downloads&keep=1', '/catalog/apps?keep=1'],
    ['/system/notices?keep=1', '/operations/notices?keep=1'],
    ['/system/app-downloads', '/catalog/apps'],
    ['/system?section=notices', '/operations/notices'],
  ])('maps legacy location %s to %s and preserves other query parameters', (path, target) => {
    expect(render(path)).toContain(`data-redirect="${target.replaceAll('&', '&amp;')}"`)
  })
  it('renders the overview title and loading state before metrics arrive', () => {
    const html = render('/dashboard', 'admin', true)
    expect(html).toContain('<h1>管理员总览</h1>')
    expect(html).toContain('content-skeleton')
  })
  it.each([
    ['/plans', '套餐'],
    ['/users?panel=codes', '兑换码'],
    ['/delivery/tickets', '工单'],
    ['/operations/notices', '公告'],
    ['/kb/manage', '知识库'],
    ['/catalog/apps', '客户端下载'],
    ['/audit-logs', '审计日志'],
    ['/users', '用户'],
    ['/invites', '邀请'],
    ['/users/recycle-bin', '回收站'],
  ])('renders the page title once on %s', (path, title) => {
    const html = render(path)
    expect(html).toContain(`<h1>${title}</h1>`)
    expect(html).not.toContain(`<h2>${title}</h2>`)
  })
  it('keeps the filter controls and total in the audit card', () => {
    const html = render('/audit-logs')
    expect(html).toContain('<div class="sp-filter-bar audit-filters" role="group" aria-label="筛选">')
    for (const field of ['操作', '管理员 ID', '开始时间', '结束时间']) {
      expect(html).toContain(`<label class="filter-field"><span>${field}</span><input`)
    }
    expect(html).toContain('共 0 条')
    expect(html).toContain('1 / 1 页')
  })
  it('renders the count and bounded previous and next controls', () => {
    const html = renderToStaticMarkup(createElement(OperationsFooter, {
      total: 41,
      pagination: { page: 3, pageCount: 3, onPageChange: vi.fn() },
    }))
    expect(html).toContain('共 41 条')
    expect(html).toContain('3 / 3 页')
    expect(html).toMatch(/aria-label="上一页"(?! disabled)/)
    expect(html).toContain('aria-label="下一页" disabled=""')
  })
  it('gives each row action popover its own labelled trigger', () => {
    const html = renderToStaticMarkup(createElement('div', null,
      createElement(OperationsActions, { label: '管理甲' }, createElement('button', null, '编辑')),
      createElement(OperationsActions, { label: '管理乙' }, createElement('button', null, '删除')),
    ))
    const targets = [...html.matchAll(/popovertarget="([^"]+)"/gi)].map((match) => match[1])
    expect(new Set(targets).size).toBe(2)
    expect(html).toContain('aria-label="管理甲"')
    expect(html).toContain('aria-label="管理乙"')
    for (const target of targets) expect(html).toContain(`id="${target}" popover="auto"`)
  })
  it('keeps the download editor directly accessible', () => {
    const html = render('/catalog/apps')
    expect(html).toContain('客户端列表')
    expect(html).toContain('添加客户端')
    expect(render('/operations/notices')).toContain('公告')
  })
  it('keeps security, theme and logout in the administrator avatar menu', () => {
    const html = render('/users')
    const menu = nav(html, '管理员账号菜单')
    expect(menu).toContain('href="/account"')
    expect(menu).toContain('退出登录')
    expect(menu).toContain('aria-label="主题"')
    expect(menu).toContain('跟随系统')
    expect(menu).toContain('浅色')
    expect(menu).toContain('深色')
    expect(html).not.toContain('theme-control')
  })
  it('keeps a single account menu below the mobile navigation with account actions', () => {
    const html = render('/users', 'admin', true)
    expect(html).not.toContain('admin-mobile-dock')
    expect(html).toMatch(/<dialog[^>]*admin-drawer[\s\S]*?admin-sidebar-nav[\s\S]*?admin-account-sidebar[\s\S]*?<\/dialog>/)
    expect(html.match(/aria-label="管理员账号菜单"/g)).toHaveLength(1)
    const menu = nav(html, '管理员账号菜单')
    expect(links(menu)).toEqual(['/account'])
    expect(menu).toContain('aria-label="主题"')
    expect(menu).toContain('退出登录')
    expect(menu).not.toContain('底栏')
  })
  it('reserves the mobile admin drawer slot without topbar branding or account controls', () => {
    const html = render('/users', 'admin', true)
    expect(html).toContain('admin-drawer-slot')
    expect(html).not.toContain('site-mobile-brand')
    expect(html.match(/<header class="workspace-topbar".*?<\/header>/s)?.[0]).not.toContain('admin-account')
  })
  it.each(['/me/plans', '/nodes'])('renders %s with the same two desktop and mobile destinations', path => {
    expect(userSidebar.map(item => item.label)).toEqual(['我的套餐', '节点'])
    for (const [mobile, label] of [[false, '主导航'], [true, '快捷导航']] as const) {
      const html = render(path, 'user', mobile)
      const navigation = nav(html, label)
      expect(links(navigation)).toEqual(['/me/plans', '/nodes'])
      expect(html.match(/aria-current="page"/g)).toHaveLength(1)
      expect(navigation).toContain('href="' + path + '"')
    }
  })

  it.each(['/home', '/subscriptions', '/apps', '/notices', '/kb', '/kb/article_1', '/tickets', '/tickets/tkt_1',
    '/me', '/account', '/entitlement', '/entitlements', '/me/support', '/me/redemption'])('replaces the legacy destination %s', path => {
    expect(render(path, 'user')).toContain('data-redirect="/me/plans" data-replace="true"')
  })

  it.each(['/subscriptions?subscription=abc', '/me/plans/abc'])('preserves the focused plan from %s', path => {
    expect(render(path, 'user')).toContain('data-redirect="/me/plans?subscription=abc" data-replace="true"')
  })

  it('keeps security, theme and sign-out in the avatar menu', () => {
    const html = render('/me/plans', 'user')
    const menu = nav(html, '账号菜单')
    expect(links(menu)).toEqual(['/me/security'])
    expect(menu).toContain('安全设置')
    expect(menu).toContain('退出登录')
    expect(menu).toContain('主题')
    expect(render('/me/security', 'user')).toContain('修改密码')
    expect(render('/me/notifications', 'user')).toContain('通知偏好')
  })

  it('shows one mobile topbar title on user pages and retains administrator title behavior', () => {
    for (const [path, role] of [['/me/plans', 'user'], ['/nodes', 'user'], ['/users', 'admin']] as const) {
      const html = render(path, role, true)
      expect(html).toContain(role === 'admin' ? 'admin-menu-trigger' : 'site-mobile-brand')
      expect(html.includes('site-mobile-brand')).toBe(role === 'user')
      expect(html).toContain('data-mobile-title="page"')
      expect(html).not.toContain('mobile-topbar-title')
    }
    const dashboard = render('/dashboard', 'admin', true)
    expect(dashboard).toContain('data-mobile-title="brand"')
    expect(dashboard).toContain('<strong class="mobile-topbar-title">SubPanel</strong>')
  })
  it.each(['/users', '/invites', '/users/recycle-bin', '/system', '/system/distribution', '/catalog/apps', '/operations/notices', '/audit-logs', '/delivery/tickets/tkt_1'])('retains administrator protection on %s', path => {
    expect(render(path, 'user')).toContain('data-redirect="/me/plans" data-replace="true"')
  })
  it.each([
    ['/invites', '/users'], ['/users/recycle-bin', '/users'], ['/system/mail', '/system'],
    ['/delivery/tickets/tkt_1', '/delivery/tickets'], ['/kb/manage', '/kb/manage'],
    ['/me/plans/', '/me/plans'], ['/nodes', '/nodes'],
  ])('highlights %s under %s', (path, owner) => expect(navigationActive(path, owner)).toBe(true))
})
