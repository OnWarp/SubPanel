import { expect, test, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const outDir = join(process.cwd(), 'development', 'screenshots', process.env.SKIN_SHOTS_DIR || 'skin-phase3-before')
mkdirSync(outDir, { recursive: true })

type Layout = 'sidebar' | 'drawer' | 'topbar' | 'floating' | 'inset' | 'desktop'
const shots = [
  ['admin', 'sidebar', 1440, 'light'],
  ['admin', 'sidebar', 1440, 'dark'],
  ['admin', 'drawer', 390, 'light'],
  ['admin', 'drawer', 390, 'dark'],
  ['admin', 'topbar', 1440, 'light'],
  ['user', 'floating', 390, 'light'],
  ['user', 'floating', 390, 'dark'],
  ['user', 'inset', 390, 'light'],
  ['user', 'inset', 390, 'dark'],
  ['user', 'desktop', 1440, 'light'],
] as const satisfies ReadonlyArray<readonly ['admin' | 'user', Layout, number, 'light' | 'dark']>

async function mockShell(page: Page, role: 'admin' | 'user') {
  const user = { id: 'skin-' + role, username: role === 'admin' ? 'admin' : 'skin-reader', role, enabled: true, email: null, avatarUrl: null }
  const plans = {
    total: 1, active: 1, expired: 0, pending: 0, disabled: 0,
    accessStatus: 'active', validUntil: null, hasPermanentActivePlan: true,
  }
  await page.route('**/api/**', route => {
    switch (new URL(route.request().url()).pathname) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user } })
      case '/api/account/profile': return route.fulfill({ json: { user, avatar: { url: null } } })
      case '/api/admin/overview': return route.fulfill({ json: {
        availability: 'available',
        metrics: { enabledNodes: 3, enabledSources: 2, enabledUsers: 1, expiringPlans: 0 },
        nodeRefresh: { data: { current: null, lastCompleted: null, lastAttempt: null, lastAllSucceededAt: null } },
        systemStatuses: [{ id: 'notifications', state: 'disabled' }],
        attentionItems: { sourceFailures: 0, expiringPlans: 0 },
        subscriptionAccess: { availability: 'no_data' },
      } })
      case '/api/me/overview': return route.fulfill({ json: { user, plans, nodeCount: 3, serverTime: '2026-01-01T00:00:00.000Z' } })
      case '/api/me/subscriptions': return route.fulfill({ json: { packages: [{
        instanceId: 'skin-pending', name: '待激活套餐', activationStatus: 'pending', status: 'pending', expiresAt: null,
      }] } })
      case '/api/me/home-shortcuts': return route.fulfill({ json: { items: [] } })
      case '/api/notices': return route.fulfill({ json: { notices: [] } })
      case '/api/user/navigation': return route.fulfill({ json: { items: ['home', 'subscriptions', 'nodes', 'me'] } })
      default: return route.fulfill({ status: 404, json: {} })
    }
  })
}

for (const [role, layout, width, colorScheme] of shots) {
  const name = [role, layout, width, colorScheme].join('-')
  test(name, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
    // Phase 6: the default theme is light; seed an explicit dark preference
    // so this test keeps asserting the dark rendering (the admin layout JSON
    // is seeded from subpanel.theme on first login).
    if (colorScheme === 'dark') {
      await page.addInitScript(() => {
        localStorage.setItem('subpanel.theme', 'dark')
        localStorage.setItem('subpanel:layout:guest:theme', 'dark')
      })
    }
    if (layout === 'inset' || layout === 'floating') {
      await page.addInitScript(style => localStorage.setItem('subpanel:mobile-bar', style), layout)
    }
    await mockShell(page, role)
    await page.goto(role === 'admin' ? '/dashboard' : '/home')
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)

    if (role === 'admin') {
      await expect(page.getByRole('region', { name: '上次全局节点拉取' })).toBeVisible()
    } else {
      await expect(page.getByRole('heading', { name: '服务摘要', exact: true })).toBeVisible()
      await expect(page.getByRole('region', { name: '需要处理的事' }).getByText('待激活', { exact: true })).toBeVisible()
    }

    if (layout === 'topbar') {
      await page.locator('.sidebar .admin-account summary').click()
      await page.getByRole('button', { name: '顶部导航', exact: true }).click()
      await expect(page.locator('.admin-desktop-topbar .admin-top-navigation a.active')).toHaveText('概览')
    } else if (layout === 'drawer') {
      const trigger = page.getByRole('button', { name: '打开管理菜单' })
      await trigger.click()
      await expect(trigger).toHaveAttribute('aria-expanded', 'true')
      const drawer = page.getByRole('dialog', { name: 'SubPanel' })
      await expect(drawer).toBeVisible()
      await expect(drawer.getByRole('link', { name: '概览' })).toHaveAttribute('aria-current', 'page')
    } else if (layout === 'floating' || layout === 'inset') {
      await expect(page.locator('.app-layout')).toHaveAttribute('data-mobile-bar', layout)
      const dock = page.getByRole('navigation', { name: '快捷导航' })
      await expect(dock).toBeVisible()
      await expect(dock.getByRole('link', { name: '首页' })).toHaveAttribute('aria-current', 'page')
    } else {
      await expect(page.locator('.sidebar nav a[aria-current="page"]')).toBeVisible()
    }

    await page.mouse.move(width - 1, 0)
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    await page.screenshot({ path: join(outDir, name + '.png'), animations: 'disabled', caret: 'hide', scale: 'css' })
    expect(errors).toEqual([])
  })
}
