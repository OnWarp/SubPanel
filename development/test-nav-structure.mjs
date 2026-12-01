// Built-client navigation acceptance checks; APIs are intercepted without a server.
// Run after npm run build in a sandbox that permits Chromium sockets.
import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
let role = 'admin'
let signedOut = false
let downloadsEnabled = true
const calls = []
const defaultItems = ['home', 'subscriptions', 'nodes', 'me']
const userNavigation = { schemaVersion: 1, revision: 0, items: defaultItems }
const subscription = {
  source: 'plans', status: 'none', expiresAt: null, lastExpiredAt: null, latestExpiresAt: null,
  nextExpiryAt: null, expiringSoonCount: 0, permanent: false, subscriptionUrl: null,
  supportedFormats: [], importPlatforms: [], shareEnabled: false, hasAvailableNodes: false, nodeCount: 0, packages: [],
}
const serverTime = new Date().toISOString()
const available = { collectedAt: serverTime, availability: 'available' }
const overview = {
  generatedAt: serverTime,
  availability: 'available',
  metrics: { ...available, enabledUsers: 0, enabledNodes: 0, enabledSources: 0, expiringPlans: 0 },
  nodeRefresh: { ...available, data: { current: null, lastCompleted: null, lastAttempt: null, lastAllSucceededAt: null } },
  attentionItems: { ...available, sourceFailures: 0, expiringPlans: 0 },
  systemStatuses: [],
  subscriptionAccess: { collectedAt: serverTime, availability: 'no_data' },
}
const errors = []
page.on('pageerror', error => errors.push(error.message))
// localhost is a secure context, so the built client can use crypto.randomUUID during render.
await page.route('http://localhost/**', async route => {
  const url = new URL(route.request().url())
  if (!url.pathname.startsWith('/api/')) {
    const path = url.pathname
    const file = path.startsWith('/assets/') || ['/theme-init.js', '/logo.png'].includes(path) ? path : '/index.html'
    const contentType = file.endsWith('.js') ? 'text/javascript'
      : file.endsWith('.css') ? 'text/css' : file.endsWith('.png') ? 'image/png' : 'text/html'
    return route.fulfill({ body: await readFile(resolve('dist/client' + file)), contentType })
  }
  calls.push(url.pathname + url.search)
  const user = { id: role === 'admin' ? 'usr_admin' : 'usr_member', username: 'test', role, enabled: true, email: null, emailVerifiedAt: null }
  let body
  if (url.pathname === '/api/bootstrap') body = { initialized: true, user: signedOut ? null : user }
  else if (url.pathname === '/api/admin/overview') body = overview
  else if (url.pathname === '/api/register/config') body = { mode: 'closed' }
  else if (url.pathname === '/api/account/logout') { signedOut = true; body = { ok: true } }
  else if (url.pathname === '/api/admin/users') body = { users: [], total: 0, page: 1, pageSize: 20 }
  else if (url.pathname === '/api/admin/invitations') body = { invitations: [], total: 0 }
  else if (url.pathname === '/api/admin/catalog') body = { schemaVersion: 2, revision: 1, updatedAt: serverTime, sources: [], nodes: [], groups: [] }
  else if (url.pathname === '/api/user/navigation') body = userNavigation
  else if (url.pathname === '/api/admin/system/user-navigation') body = { ...userNavigation, defaultItems, modules: { knowledge: true, downloads: downloadsEnabled } }
  else if (url.pathname === '/api/user/subscription') body = subscription
  else if (url.pathname === '/api/me/overview') body = {
    user: { id: user.id, username: user.username, email: null, avatarUrl: null },
    plans: {
      total: 0, active: 0, expired: 0, pending: 0, disabled: 0, accessStatus: 'none',
      validUntil: null, hasPermanentActivePlan: false, nextExpiryAt: null, expiringSoonCount: 0, lastExpiredAt: null,
    },
    serverTime,
  }
  else if (url.pathname === '/api/admin/shares') body = { shares: [] }
  else if (url.pathname === '/api/admin/plans') body = { plans: [] }
  else if (url.pathname === '/api/admin/tickets') body = { tickets: [], total: 0 }
  else if (url.pathname === '/api/admin/kb/categories') body = { categories: [] }
  else if (url.pathname === '/api/admin/kb/articles') body = { articles: [], total: 0 }
  else if (url.pathname === '/api/admin/audit-logs') body = { logs: [], pagination: { total: 0, pageCount: 1 } }
  else if (['/api/account/subscriptions', '/api/admin/subscriptions'].includes(url.pathname)) body = { subscriptions: [] }
  else if (url.pathname === '/api/admin/system/registration') body = { mode: 'open' }
  else if (url.pathname === '/api/admin/email-domains') body = { domains: [] }
  else if (url.pathname === '/api/admin/system/mail') body = { settings: { provider: 'smtp', from: '', smtpHost: '', smtpPort: null, smtpUser: '', smtpPasswordSet: false, resendApiKeySet: false } }
  else if (url.pathname === '/api/admin/mail-templates') body = { templates: [] }
  else if (url.pathname === '/api/admin/mail-broadcasts') body = { broadcasts: [] }
  else if (url.pathname === '/api/admin/system/reminders') body = { reminder_days: 3 }
  else if (url.pathname === '/api/admin/system/domains') body = { panel: [], subscription: [], primaryPanelDomainId: null, primarySubscriptionDomainId: null, restrictionEnabled: false }
  else if (url.pathname.endsWith('/subscription-platforms')) body = { platforms: [] }
  else if (url.pathname === '/api/admin/share-settings') body = { settings: { enabled: true, createAllowed: true, maxSharesPerSubscription: 10, maxActiveSharesPerUser: 10, maxValidityDays: 30, defaultAllowOriginalLink: false, defaultAccessControl: 'none', requireLoginDefault: false, publicBaseUrl: '' } }
  else if (url.pathname === '/api/admin/system/subscription-templates') body = { templates: [], defaultId: null }
  else if (url.pathname === '/api/admin/operations/status') body = { ok: true, version: '0.1.0', cron: null }
  else if (url.pathname === '/api/admin/system/status') body = { status: { databaseName: 'test', modules: [], migrations: [] } }
  else if (url.pathname === '/api/admin/system/app-downloads') body = { enabled: true }
  else if (url.pathname === '/api/admin/apps') body = { apps: [] }
  else if (url.pathname.endsWith('/notices')) body = { notices: [], total: 0 }
  else if (url.pathname === '/api/apps') body = { downloadsEnabled, apps: [] }
  else if (url.pathname === '/api/account/profile') body = { user, avatar: { url: '', kind: 'dicebear', seed: 'test' }, emailBound: false, session: null }
  else if (url.pathname === '/api/user/nodes') body = { hasActiveSubscription: false, nodes: [], total: 0, groupOptions: [], subscriptionOptions: [] }
  else if (url.pathname === '/api/tickets') body = { tickets: [], total: 0 }
  else if (url.pathname === '/api/kb') body = { categories: [] }
  return body === undefined
    ? route.fulfill({ status: 404, json: { message: 'Fixture endpoint not found' } })
    : route.fulfill({ json: body })
})
const main = () => page.locator('main.workspace-content')
const go = path => page.goto('http://localhost' + path)
try {
  await go('/dashboard')
  const sidebar = page.getByRole('navigation', { name: '主导航' })
  await sidebar.waitFor()
  assert.deepEqual(await sidebar.getByRole('link').allTextContents(), ['概览', '节点管理', '套餐管理', '用户管理', '操作记录', '运营管理', '系统设置'])
  assert.equal(await page.locator('.sidebar').evaluate(element => element.getBoundingClientRect().width), 216)
  assert.equal(await sidebar.evaluate(element => element.scrollHeight <= element.clientHeight), true)
  await page.getByRole('button', { name: '收起侧栏' }).click()
  await page.reload()
  await page.getByRole('button', { name: '展开侧栏' }).waitFor()
  assert.equal(await page.locator('.sidebar').evaluate(element => element.getBoundingClientRect().width), 56)
  const nodeLink = sidebar.getByRole('link', { name: '节点管理' })
  assert.equal(await nodeLink.getAttribute('title'), '节点管理')
  await nodeLink.focus()
  await page.keyboard.press('Enter')
  await page.waitForURL('**/catalog/nodes')
  await page.getByRole('button', { name: '展开侧栏' }).click()
  for (const [domain, name, destinations] of [
    ['节点管理', '节点管理导航', [['来源', '/catalog/sources'], ['节点组', '/catalog/groups']]],
    ['套餐管理', '套餐管理导航', [['分享', '/delivery/shares'], ['套餐', '/plans']]],
    ['运营管理', '运营管理导航', [['公告', '/operations/notices'], ['知识库', '/kb/manage'], ['客户端下载', '/catalog/apps']]],
  ]) {
    await sidebar.getByRole('link', { name: domain, exact: true }).click()
    const tabs = page.getByRole('navigation', { name })
    for (const [label, path] of destinations) {
      const tab = tabs.getByRole('link', { name: label, exact: true })
      await tab.click()
      await page.waitForURL('**' + path)
      await expect(tab).toHaveAttribute('aria-current', 'page')
      await expect(sidebar.getByRole('link', { name: domain, exact: true })).toHaveAttribute('aria-current', 'location')
    }
  }

  await go('/users?keep=1')
  const tabs = () => page.getByRole('navigation', { name: '用户管理子页' })
  await tabs().getByRole('link', { name: '邀请', exact: true }).click()
  assert.equal(new URL(page.url()).pathname, '/invites')
  assert.equal(new URL(page.url()).search, '?keep=1')
  await page.reload()
  await expect(tabs().getByRole('link', { name: '邀请', exact: true })).toHaveAttribute('aria-current', 'page')
  await tabs().getByRole('link', { name: '回收站', exact: true }).click()
  await main().getByText('回收站是空的').waitFor()
  assert.ok(calls.some(call => call.includes('/api/admin/users?deleted=only')))
  await page.reload()
  await main().getByText('回收站是空的').waitFor()
  await page.goBack()
  assert.equal(new URL(page.url()).pathname, '/invites')

  await go('/system?section=domain&subscription=sub_1')
  await page.waitForURL('**/system/distribution?subscription=sub_1')
  const usage = main().getByRole('navigation', { name: '域名用途' })
  await expect(main().getByRole('region', { name: '面板域名', exact: true })).toBeVisible()
  await usage.getByRole('link', { name: '订阅域名', exact: true }).click()
  await expect(main().getByRole('region', { name: '订阅域名', exact: true })).toBeVisible()
  await usage.getByRole('link', { name: '面板域名', exact: true }).click()
  await page.waitForURL('**/system/distribution?subscription=sub_1')
  const settings = () => page.getByRole('navigation', { name: '系统设置导航' })
  for (const [label, key] of [['注册设置', 'registration'], ['邮件设置', 'mail'], ['运行状态', 'status'], ['用户导航', 'user-navigation'], ['订阅分发', 'distribution']]) {
    await settings().getByRole('link', { name: label, exact: true }).click()
    await page.waitForURL(`**/system/${key}?subscription=sub_1`)
    await page.reload()
    await expect(settings().getByRole('link', { name: label, exact: true })).toHaveAttribute('aria-current', 'page')
  }
  await settings().getByRole('link', { name: '审计日志', exact: true }).click()
  await page.waitForURL('**/audit-logs?subscription=sub_1')
  await expect(settings().getByRole('link', { name: '审计日志', exact: true })).toHaveAttribute('aria-current', 'page')

  await go('/system?tab=app-downloads&keep=1')
  await page.waitForURL('**/catalog/apps?keep=1')
  await main().getByRole('switch', { name: '显示客户端下载板块' }).waitFor()
  await page.getByRole('heading', { name: '客户端下载', exact: true }).first().waitFor()
  await go('/system#notices')
  await page.waitForURL('**/operations/notices')
  await main().getByRole('button', { name: '新建公告', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '新建公告' }).getByRole('button', { name: '发布公告' })).toBeVisible()
  await page.keyboard.press('Escape')

  await page.locator('.sidebar .user-center summary').click()
  const accountMenu = page.locator('.sidebar').getByRole('navigation', { name: '管理员账号菜单' })
  await accountMenu.getByRole('link', { name: '账户安全' }).click()
  await page.waitForURL('**/account')
  await page.locator('.sidebar .user-center summary').click()
  await page.getByRole('button', { name: '外观', exact: true }).click()
  await page.getByRole('menuitem', { name: '深色', exact: true }).click()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  await accountMenu.getByRole('button', { name: '退出登录' }).click()
  await page.waitForURL('**/login')

  signedOut = false
  await page.setViewportSize({ width: 390, height: 844 })
  await go('/users')
  const drawer = page.getByRole('dialog', { name: 'SubPanel' })
  const openDrawer = () => page.getByRole('button', { name: '打开管理菜单' }).click()
  await openDrawer()
  await expect(drawer.getByRole('link', { name: '用户管理', exact: true })).toHaveAttribute('aria-current', 'location')
  await drawer.getByRole('link', { name: '运营管理', exact: true }).click()
  await page.waitForURL('**/delivery/tickets')
  await page.getByRole('navigation', { name: '运营管理导航' }).getByRole('link', { name: '客户端下载', exact: true }).click()
  await page.waitForURL('**/catalog/apps')
  await openDrawer()
  await drawer.getByRole('link', { name: '系统设置', exact: true }).click()
  await page.waitForURL('**/system/registration')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)

  role = 'user'
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await go('/me')
    const nav = width === 390 ? page.locator('.nav-dock') : page.locator('.nav-sidebar')
    assert.deepEqual(await nav.getByRole('link').allTextContents(), ['首页', '订阅', '节点', '我的'])
    await expect(page.getByRole('navigation', { name: '常用功能' }).getByRole('link'))
      .toHaveText(['首页', '订阅', '节点', '公告', '工单', '知识库', '下载'])
    await page.getByRole('link', { name: '帮助与支持', exact: true }).click()
    const help = page.getByRole('navigation', { name: '帮助与支持' })
    await expect(help.getByRole('link')).toHaveText(['公告', '知识库', '工单', '客户端下载'])
    await help.getByRole('link', { name: '公告', exact: true }).click()
    await expect(nav.getByRole('link', { name: '我的', exact: true })).toHaveAttribute('aria-current', 'page')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  }
  await go('/home')
  await page.getByRole('link', { name: '打开订阅', exact: true }).click()
  await page.waitForURL('**/subscriptions')
  await expect(main().getByText('未开通', { exact: true })).toBeVisible()
  await page.goBack()
  await page.waitForURL('**/home')
  await main().getByRole('navigation', { name: '快捷入口' }).getByRole('link', { name: '下载客户端', exact: true }).click()
  await page.waitForURL('**/apps')
  await go('/system/distribution')
  await page.waitForURL('**/subscriptions')
  downloadsEnabled = false
  const downloadsResponse = page.waitForResponse('**/api/apps')
  await go('/me')
  assert.equal((await (await downloadsResponse).json()).downloadsEnabled, false)
  await expect(page.getByRole('navigation', { name: '常用功能' }).getByRole('link'))
    .toHaveText(['首页', '订阅', '节点', '公告', '工单', '知识库'])
  await page.getByRole('link', { name: '帮助与支持', exact: true }).click()
  await expect(page.getByRole('navigation', { name: '帮助与支持' }).getByRole('link'))
    .toHaveText(['公告', '知识库', '工单'])
  assert.deepEqual(errors, [])
  console.log('PASS: user-management/history/refresh, settings/legacy query mapping, operations ownership, avatar/security/theme/logout, mobile admin drawer, four user entries, support ownership and role guards')
} finally { await browser.close() }
