import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OperationsActions, OperationsFooter } from '../../../src/features/admin/OperationsCard'
import { AppRouter } from '../../../src/app/router'
import { adminDomainForPath, navigationActive, userSidebar } from '../../../src/app/navigation'
import { ToastProvider } from '../../../src/ui/Toast'

const session = vi.hoisted(() => ({ role: 'admin', mobile: false }))
vi.mock('../../../src/app/session', () => ({
  useSession: () => ({ initialized: true, loading: false, user: { id: 'usr_1', username: 'test', role: session.role }, logout: async () => undefined }),
}))
vi.mock('../../../src/app/layout', () => ({ useMobileViewport: () => session.mobile }))
vi.mock('../../../src/theme/ThemeProvider', () => ({
  useTheme: () => ({ mode: 'light', preference: 'system', setPreference: () => undefined }),
}))
vi.mock('../../../src/ui/PageHeader', () => ({
  PageHeader: ({ title, actions, leading, trailing, navigation }: {
    title: string; actions?: ReactNode; leading?: ReactNode; trailing?: ReactNode; navigation?: ReactNode
  }) => createElement('header', null, leading, createElement('h1', null, title), actions, trailing, navigation),
}))
vi.mock('react-router-dom', async importOriginal => {
  const actual = await importOriginal<typeof import('react-router-dom')>()
  return { ...actual, Navigate: ({ to, replace }: { to: string | { pathname: string; search?: string }; replace?: boolean }) =>
    createElement('span', { 'data-redirect': typeof to === 'string' ? to : actual.createPath(to), 'data-replace': replace }) }
})
afterEach(() => vi.unstubAllGlobals())

function render(path: string, role = 'admin', mobile = false) {
  vi.stubGlobal('document', { hidden: false })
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
function drawer(html: string) {
  return html.match(/<dialog[^>]*class="[^"]*admin-drawer[^"]*"[^>]*>[\s\S]*?<\/dialog>/)?.[0] ?? ''
}
const desktopLabels = ['概览', '节点管理', '套餐管理', '用户管理', '操作记录', '通知中心', '运营管理', '系统设置']

describe('navigation ownership and route compatibility', () => {
  const desktopDomains = ['/dashboard', '/catalog/nodes', '/plans', '/users', '/activity-events', '/notifications', '/delivery/tickets', '/system/registration']
  it('renders eight ungrouped desktop destinations and a closed mobile drawer with the same destinations', () => {
    const html = render('/invites')
    const sidebar = nav(html, '主导航')
    expect(links(sidebar)).toEqual(desktopDomains)
    expect(sidebar).not.toContain('nav-label')
    expect(sidebar.match(/aria-label="([^"]+)"/g)).toEqual(desktopLabels.map(label => `aria-label="${label}"`))
    const mobile = render('/invites', 'admin', true)
    const panel = drawer(mobile)
    expect(links(nav(panel, '主导航'))).toEqual(desktopDomains)
    expect([...nav(panel, '主导航').matchAll(/<span>([^<]*)<\/span>/g)].map(match => match[1])).toEqual(desktopLabels)
    expect(panel).toMatch(/<a(?=[^>]*href="\/users")(?=[^>]*aria-current="location")/)
    expect(panel).not.toMatch(/<dialog[^>]* open[ =>]/)
    expect(mobile).toMatch(/<button(?=[^>]*aria-label="打开管理菜单")(?=[^>]*aria-expanded="false")/)
    expect(mobile).not.toContain('nav-dock')
    expect(nav(render('/dashboard'), '节点管理导航')).toBe('')
  })

  it.each([
    ['节点管理导航', '/catalog/nodes', ['/catalog/nodes', '/catalog/sources']],
    ['套餐管理导航', '/plans', ['/plans', '/delivery/redemptions']],
    ['用户管理子页', '/users', ['/users', '/invites', '/users/recycle-bin']],
    ['运营管理导航', '/delivery/tickets', ['/delivery/tickets', '/operations/notices', '/kb/manage', '/catalog/apps', '/system/user-settings', '/operations/distribution', '/operations/providers']],
    ['系统设置导航', '/system/registration', ['/system/registration', '/system/mail', '/system/site', '/system/agent', '/audit-logs']],
  ] as const)('keeps %s visible across its routes and highlights the current page and domain', (label, owner, routes) => {
    for (const path of routes) {
      const html = render(path)
      const sidebar = nav(html, '主导航')
      const tabs = nav(html, label)
      expect(links(tabs)).toEqual(routes)
      expect(sidebar.match(/aria-current="location"/g)).toHaveLength(1)
      expect(tabs.match(/aria-current="page"/g)).toHaveLength(1)
      expect(sidebar).toMatch(new RegExp(`<a(?=[^>]*href="${owner}")(?=[^>]*aria-current="location")`))
      expect(tabs).toMatch(new RegExp(`<a(?=[^>]*href="${path}")(?=[^>]*aria-current="page")`))
      const panel = drawer(render(path, 'admin', true))
      expect(panel.match(/aria-current="location"/g)).toHaveLength(1)
      expect(panel).toMatch(new RegExp(`<a(?=[^>]*href="${owner}")(?=[^>]*aria-current="location")`))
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
    expect(adminDomainForPath(path)?.to).toBe('/notifications')
    expect(nav(html, '主导航')).toMatch(/<a(?=[^>]*href="\/notifications")(?=[^>]*aria-current="page")/)
    expect(html).toContain('<h1>通知中心</h1>')
    expect(html).toContain('正在加载投递记录')
    expect(html).toContain(`aria-expanded="${settingsOpen}"`)
    expect(nav(html, '通知中心导航')).toBe('')
    expect(Boolean(nav(html, '通知设置分区'))).toBe(settingsOpen)
    if (settingsOpen) expect(nav(html, '通知设置分区')).toMatch(new RegExp(`<a(?=[^>]*href="${path}")(?=[^>]*aria-current="page")`))
  })

  it('keeps redemption management under subscription navigation', () => {
    const html = render('/delivery/redemptions')
    expect(links(nav(html, '套餐管理导航'))).toContain('/delivery/redemptions')
    expect(links(nav(html, '主导航'))).not.toContain('/delivery/redemptions')
    expect(links(drawer(render('/delivery/redemptions', 'admin', true)))).not.toContain('/delivery/redemptions')
  })

  it.each([
    ['/plans/plan_1', '/plans', '套餐管理导航'],
    ['/delivery/tickets/tkt_1', '/delivery/tickets', '运营管理导航'],
  ])('highlights the drawer domain without repeating list tabs on %s', (path, owner, label) => {
    const desktop = render(path)
    const mobile = render(path, 'admin', true)
    const destination = new RegExp(`<a(?=[^>]*href="${owner}")(?=[^>]*aria-current="location")`)
    expect(nav(desktop, '主导航')).toMatch(destination)
    expect(nav(desktop, label)).toBe('')
    expect(drawer(mobile)).toMatch(destination)
    expect(nav(mobile, label)).toBe('')
  })
  it('keeps user and settings tab queries on navigation', () => {
    expect(links(nav(render('/invites/?keep=1'), '用户管理子页'))).toEqual(
      ['/users?keep=1', '/invites?keep=1', '/users/recycle-bin?keep=1'],
    )
    expect(links(nav(render('/system/mail?keep=1'), '系统设置导航'))).toContain('/system/agent?keep=1')
  })
  it.each([
    ['/dashboard', '管理员总览'], ['/catalog/nodes', '节点'], ['/catalog/sources', '来源'], ['/plans', '套餐管理'], ['/delivery/redemptions', '兑换码'], ['/users/usr_2', '用户详情'],
    ['/delivery/tickets', '工单'], ['/delivery/tickets/tkt_1', '工单'], ['/kb/manage', '知识库'],
    ['/catalog/apps', '客户端下载'], ['/operations/notices', '公告'], ['/audit-logs', '审计日志'], ['/account', '账户安全'],
  ])('keeps administrator route %s reachable', (path, marker) => {
    const html = render(path)
    expect(html).toContain('workspace-content')
    expect(html).toContain(marker)
  })
  it.each([
    ['registration', '正在加载注册设置'], ['mail', '正在加载邮件设置'],
    ['site', '面板域名'],
  ])('renders only the %s settings subpage on direct entry', (section, marker) => {
    const html = render(`/system/${section}`)
    expect(html).toContain(marker)
    expect(html).not.toContain('sys-app-downloads-title')
  })
  it.each([
    ['/system', '/system/registration'],
    ['/system/status', '/dashboard'],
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
    ['/delivery/redemptions', '兑换码'],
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
    expect(html).toContain('aria-label="管理甲"><svg')
    expect(html).toContain('aria-label="管理乙"><svg')
    for (const target of targets) expect(html).toContain(`id="${target}" popover="auto"`)
  })
  it('renders the administrator client list and its editor entry', () => {
    const html = render('/catalog/apps')
    expect(html).toContain('aria-label="客户端列表"')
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
  it('keeps a single account menu in the mobile drawer with account actions', () => {
    const html = render('/users', 'admin', true)
    expect(html).toContain('admin-account-drawer')
    expect(html).not.toContain('admin-toolbar-account')
    expect(html.match(/aria-label="管理员账号菜单"/g)).toHaveLength(1)
    const menu = nav(html, '管理员账号菜单')
    expect(links(menu)).toEqual(['/account'])
    expect(menu).toContain('aria-label="主题"')
    expect(menu).toContain('退出登录')
    expect(menu).not.toContain('底栏')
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
      expect(html).toContain('site-mobile-brand')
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
