import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const baseURL = process.env.LAYOUT_SWITCH_BASE_URL ?? 'http://127.0.0.1:4182'
const output = 'development/screenshots'
const browser = await chromium.launch({ headless: true })

try {
  const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
  let role = 'admin'
  const collectedAt = new Date().toISOString()
  const available = { collectedAt, availability: 'available' }
  const overview = {
    generatedAt: collectedAt,
    availability: 'available',
    metrics: { ...available, enabledUsers: 1284, enabledNodes: 20, enabledSources: 4, expiringPlans: 0 },
    nodeRefresh: { ...available, data: { current: null, lastCompleted: null, lastAttempt: null, lastAllSucceededAt: null } },
    attentionItems: { ...available, sourceFailures: 0, expiringPlans: 0 },
    systemStatuses: [],
    subscriptionAccess: { collectedAt, availability: 'no_data' },
  }
  await page.route('**/api/**', route => {
    const user = { id: role, username: role, role, enabled: true, email: null, emailVerifiedAt: null }
    const fixtures = {
      '/api/bootstrap': { initialized: true, user },
      '/api/account/profile': { user, emailBound: false, avatar: { url: '/logo.png' }, session: null },
      '/api/admin/overview': overview,
      '/api/me/overview': {
        user: { id: user.id, username: user.username, email: null, avatarUrl: null },
        plans: {
          total: 0, active: 0, expired: 0, pending: 0, disabled: 0, accessStatus: 'none',
          validUntil: null, hasPermanentActivePlan: false, nextExpiryAt: null, expiringSoonCount: 0, lastExpiredAt: null,
        },
        serverTime: collectedAt,
      },
      '/api/user/navigation': { schemaVersion: 1, revision: 0, items: ['home', 'subscriptions', 'nodes', 'me'] },
      '/api/kb': { categories: [] },
      '/api/apps': { downloadsEnabled: true, apps: [] },
    }
    const path = new URL(route.request().url()).pathname
    return route.fulfill({ status: path in fixtures ? 200 : 404, json: fixtures[path] ?? {} })
  })
  await page.addInitScript(() => {
    localStorage.setItem('subpanel.theme', 'light')
    localStorage.setItem('subpanel:admin-layout', 'topbar')
    localStorage.setItem('subpanel:mobile-bar', 'inset')
  })

  const mobileAvatar = page.locator('.topbar-account summary')
  const desktopAvatar = page.locator('.admin-desktop-topbar .admin-account summary')
  const adminMenus = page.locator('.admin-account')
  const mobileBar = adminMenus.locator('[role="group"][aria-label="底栏样式"]')
  const layout = adminMenus.locator('[role="group"][aria-label="布局"]')
  const drawerToggle = page.getByRole('button', { name: '打开管理菜单' })
  const viewport = width => page.setViewportSize({ width, height: 844 })
  const preferences = () => page.evaluate(() => {
    const admin = JSON.parse(localStorage.getItem('subpanel:layout:admin:admin'))
    return [admin.pc.navigation, admin.mobile.bar]
  })

  await mkdir(output, { recursive: true })
  await page.goto('/dashboard')
  await expect(page.getByRole('link', { name: '1284', exact: true })).toBeVisible()
  const documentBeforeResize = await page.evaluateHandle(() => document)

  await mobileAvatar.click()
  await expect(mobileBar).toHaveCount(0)
  await expect(layout).toHaveCount(0)
  await expect.poll(preferences).toEqual(['topbar', 'inset'])
  await page.screenshot({ path: join(output, 'layout-switch-split-390.png') })

  await viewport(1440)
  await desktopAvatar.click()
  await expect(layout.getByRole('button', { name: '侧边栏' })).toBeVisible()
  await expect(layout.getByRole('button', { name: '顶部导航' })).toHaveAttribute('aria-pressed', 'true')
  await expect(mobileBar).toHaveCount(0)
  await expect.poll(preferences).toEqual(['topbar', 'inset'])
  await page.screenshot({ path: join(output, 'layout-switch-split-1440.png') })

  await viewport(390)
  await expect(mobileBar).toHaveCount(0)
  await expect(layout).toHaveCount(0)
  await expect.poll(preferences).toEqual(['topbar', 'inset'])

  await viewport(768)
  await expect(desktopAvatar).toBeVisible()
  await expect(mobileBar).toHaveCount(0)
  await expect(drawerToggle).toBeHidden()
  await viewport(767)
  await expect(mobileBar).toHaveCount(0)
  await expect(layout).toHaveCount(0)
  await expect(drawerToggle).toBeVisible()
  expect(await documentBeforeResize.evaluate(original => document === original)).toBe(true)

  role = 'user'
  await viewport(1440)
  await page.goto('/me')
  await expect(page.getByRole('heading', { name: '个人中心' })).toBeVisible()
  await expect(page.getByRole('region', { name: '套餐概览' })).toBeVisible()
  await page.getByRole('navigation', { name: '设置', exact: true }).getByRole('link', { name: '显示设置' }).click()
  const settings = page.getByRole('group', { name: '底栏样式' })
  await expect(settings).toBeVisible()
  await viewport(390)
  await expect(settings).toBeVisible()
  await expect(settings.getByRole('button', { name: '内嵌' })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(preferences).toEqual(['topbar', 'inset'])
  console.log('Layout switch split, live resizing, mobile drawer breakpoint, Mine settings and preference persistence passed')
} finally {
  await browser.close()
}
