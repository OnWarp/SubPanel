// Skin Phase 2 before/after screenshots (mock-based, light theme only).
// Out dir via SKIN_SHOTS_DIR env (default skin-phase2-before).
import { expect, test, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const outDir = join(process.cwd(), 'development', 'screenshots', process.env.SKIN_SHOTS_DIR || 'skin-phase2-before')
mkdirSync(outDir, { recursive: true })

const user = { id: 'skin-reader', username: 'skin-reader', role: 'user', enabled: true, email: null, avatarUrl: null }
const admin = { id: 'skin-admin', username: 'admin', role: 'admin', enabled: true, email: 'admin@example.com', avatarUrl: null }
const names = [
  'enterprise-edge-subscription-gateway.'.repeat(4) + 'example.test',
  '全球高速网络服务旗舰套餐'.repeat(12),
]
const packages = names.map((name, index) => ({
  instanceId: `instance-${index}`, planId: `plan-${index}`, name, status: 'active', bucket: 'active',
  startsAt: Date.UTC(2026, 0, 1), expiresAt: null, permanent: true, nodeCount: 2,
  nodeCount: 1, copyable: true, issued: false, subscriptionUrl: null,
}))
const subscriptions = packages.map(item => ({ id: item.instanceId, name: item.name }))
const nodes = ['东京', '新加坡', '法兰克福'].map((name, index) => ({
  id: `node-${index}`, name, protocol: 'ss', subscriptions: index === 1 ? subscriptions : [subscriptions[index / 2]],
}))

async function mockUserPages(page: Page) {
  const current = { ...user }
  const active = 2
  const nodeCount = nodes.length
  const plans = {
    total: active, active, expired: 0, pending: 0, disabled: 0,
    accessStatus: 'active', validUntil: null, hasPermanentActivePlan: true,
  }
  await page.route('**/api/**', route => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    switch (pathname) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user: current } })
      case '/api/account/profile': return route.fulfill({ json: {
        user: current, canChangeUsername: true, avatar: { url: null },
      } })
      case '/api/me/overview': return route.fulfill({ json: { user: current, plans, nodeCount, serverTime: '2026-01-01T00:00:00.000Z' } })
      case '/api/me/home-shortcuts': return route.fulfill({ json: { items: [] } })
      case '/api/notices': return route.fulfill({ json: { notices: [] } })
      case '/api/user/navigation': return route.fulfill({ json: { items: ['home', 'subscriptions', 'nodes', 'me'] } })
      case '/api/apps': return route.fulfill({ json: { downloadsEnabled: false, apps: [] } })
      case '/api/user/subscription/presentation': return route.fulfill({ json: {
        ownsInstances: true, importPlatforms: [], shareEnabled: false,
      } })
      case '/api/me/subscriptions': return route.fulfill({ json: {
        plans, packages: packages.slice(0, active), aggregate: {
          activeCount: active, nodeCount, copyable: true, issued: false, domainConfigured: true,
          activationRequired: false, subscriptionUrl: 'https://subscriptions.example.test/s/xxxxxxxx',
        },
      } })
      case '/api/me/subscriptions/copy': return route.fulfill({ json: {
        subscriptionUrl: 'https://subscriptions.example.test/fixture/' + request.postDataJSON().instanceId,
      } })
      case '/api/user/subscription/node-browser': return route.fulfill({ json: {
        hasActiveSubscription: true, nodes, total: nodeCount,
        matched: nodeCount, protocols: ['ss'], groups: [], nextCursor: null,
      } })
      case '/api/me/plans': return route.fulfill({ json: {
        plans: packages, total: packages.length, nextCursor: null,
      } })
      case '/api/me/plans/redeem/preview': return route.fulfill({ json: { purpose: 'create', summary: { name: '测试套餐' }, candidates: [] } })
      default: return route.fulfill({ status: 404, json: {} })
    }
  })
}

async function mockAdminPages(page: Page) {
  const current = { ...admin }
  await page.route('**/api/**', route => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    switch (pathname) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user: current } })
      case '/api/account/profile': return route.fulfill({ json: {
        user: current, canChangeUsername: true, avatar: { url: null },
      } })
      case '/api/admin/overview': return route.fulfill({ json: {
        availability: 'available',
        metrics: { enabledNodes: 1, enabledSources: 2, enabledUsers: 1, expiringPlans: 0 },
        nodeRefresh: { data: { current: null, lastCompleted: null, lastAttempt: null, lastAllSucceededAt: null } },
        systemStatuses: [{ id: 'notifications', state: 'disabled' }],
        attentionItems: { sourceFailures: 0, expiringPlans: 0 },
        subscriptionAccess: { availability: 'no_data' },
      } })
      case '/api/admin/plan-definitions': return route.fulfill({ json: { plans: [], total: 0, page: 1, pageSize: 20 } })
      case '/api/admin/system/registration': return route.fulfill({ json: { mode: 'closed' } })
      case '/api/admin/email-domains': return route.fulfill({ json: { domains: [] } })
      case '/api/admin/system/status': return route.fulfill({ json: { status: { databaseName: 'subpanel-d1', modules: [], migrations: [] } } })
      case '/api/admin/operations/status': return route.fulfill({ json: { ok: true, cron: null, tasks: [] } })
      case '/api/admin/system/mail': return route.fulfill({ json: { settings: null } })
      case '/api/notices': return route.fulfill({ json: { notices: [] } })
      default: return route.fulfill({ status: 404, json: {} })
    }
  })
}

const shots: Array<{ name: string, path: string, heading: string, admin: boolean }> = [
  { name: 'home', path: '/home', heading: '服务摘要', admin: false },
  { name: 'subscriptions', path: '/subscriptions', heading: '我的订阅', admin: false },
  { name: 'nodes', path: '/nodes', heading: '节点', admin: false },
  { name: 'me', path: '/me', heading: '个人中心', admin: false },
  { name: 'dashboard', path: '/dashboard', heading: '管理员总览', admin: true },
  { name: 'plans', path: '/plans', heading: '套餐管理', admin: true },
  { name: 'system', path: '/system', heading: '系统设置', admin: true },
]

for (const shot of shots) {
  for (const width of [390, 1440]) {
    test(shot.name + '-' + width, async ({ page }) => {
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      if (shot.admin) await mockAdminPages(page)
      else await mockUserPages(page)
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.goto(shot.path)
      const heading = page.getByRole('heading', { name: shot.heading, exact: true }).first()
      const h1 = page.locator('h1').first()
      try {
        await expect(heading).toBeVisible({ timeout: 8000 })
      } catch {
        await expect(h1).toBeVisible({ timeout: 8000 })
      }
      await page.waitForTimeout(700)
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      if (errors.length > 0) console.log('[skin-shots] pageerrors on ' + shot.path + ': ' + errors.join(' | '))
      await page.screenshot({
        path: join(outDir, shot.name + '-' + width + '.png'),
        animations: 'disabled', caret: 'hide', scale: 'css',
      })
    })
  }
}
