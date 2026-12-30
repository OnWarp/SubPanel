import { expect, test } from '@playwright/test'
import type { PlanListItem, PlanSummary } from '../../../src/features/plans/my-plan-model'

const user = { id: 'member', username: '套餐测试用户', email: 'member@example.test', role: 'user', enabled: true }
const active: PlanSummary = {
  total: 1, active: 1, expired: 0, pending: 0, disabled: 0, accessStatus: 'active',
  validUntil: Date.UTC(2030, 0, 1), hasPermanentActivePlan: false,
  nextExpiryAt: Date.UTC(2030, 0, 1), expiringSoonCount: 0, lastExpiredAt: null,
}
const expired: PlanSummary = {
  ...active, active: 0, expired: 1, accessStatus: 'expired', validUntil: null,
  nextExpiryAt: null, lastExpiredAt: active.validUntil,
}
const plan: PlanListItem = {
  instanceId: 'test-plan', planId: 'test', name: '测试套餐', status: 'active', bucket: 'active',
  startsAt: Date.UTC(2025, 0, 1), expiresAt: active.validUntil, createdAt: '2025-01-01T00:00:00Z', nodeCount: 2,
}
const avatarUrl = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

for (const [width, height] of [[390, 844], [1440, 900]]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`personal center SWR and skeleton at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme: theme })
      // Phase 6: the default theme is light; seed an explicit dark
      // preference so this test keeps asserting the dark rendering.
      if (theme === 'dark') {
        await page.addInitScript(() => {
          localStorage.setItem('subpanel.theme', 'dark')
          localStorage.setItem('subpanel:layout:guest:theme', 'dark')
        })
      }
      const coldOverview = Promise.withResolvers<PlanSummary>()
      const warmOverview = Promise.withResolvers<PlanSummary>()
      const warmList = Promise.withResolvers<boolean>()
      let overviewResponse = coldOverview.promise
      let listResponse = Promise.resolve(false)
      await page.route('**/api/bootstrap', route => route.fulfill({ json: { initialized: true, user } }))
      await page.route('**/api/account/profile', route => route.fulfill({
        json: { user, emailBound: true, avatar: { url: avatarUrl }, session: null },
      }))
      await page.route('**/api/user/navigation', route => route.fulfill({ json: { items: ['home', 'subscriptions', 'nodes', 'me'] } }))
      await page.route('**/api/kb', route => route.fulfill({ json: { categories: [] } }))
      await page.route('**/api/apps', route => route.fulfill({ json: { downloadsEnabled: false, apps: [] } }))
      await page.route('**/api/me/shared-plans', route => route.fulfill({ json: { items: [] } }))
      await page.route('**/api/me/distribution', route => route.fulfill({ json: [] }))
      await page.route('**/api/me/subscriptions?view=account', route => route.fulfill({ json: { packages: [] } }))
      await page.route('**/api/me/notifications/bindings', route => route.fulfill({ json: { items: [] } }))
      await page.route('**/api/me/notifications/locale', route => route.fulfill({ json: { locale: 'zh-CN', options: ['zh-CN'] } }))
      await page.route('**/api/me/notifications/preferences', route => route.fulfill({ json: { items: [] } }))
      await page.route('**/api/me/notifications/inbox?*', route => route.fulfill({ json: { items: [], total: 0, unreadCount: 0 } }))
      await page.route('**/api/me/overview', async route => route.fulfill({
        json: { user: { ...user, avatarUrl }, plans: await overviewResponse, nodeCount: 1, serverTime: '2026-12-01T00:00:00.000Z' },
      }))
      await page.route('**/api/me/plans?*', async route => {
        const isExpired = await listResponse
        await route.fulfill({ json: {
          items: [isExpired ? { ...plan, status: 'expired', bucket: 'expired' } : plan],
          summary: isExpired ? expired : active, nextCursor: null,
        } })
      })

      await page.goto('/me')
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      const profile = page.locator('.upd-mine-profile.upd-mine-skeleton')
      const overview = page.locator('.upd-mine-overview.upd-mine-skeleton')
      await expect(profile).toBeVisible()
      await expect(overview).toBeVisible()
      const avatar = profile.locator(':scope > .content-skeleton')
      await expect(avatar).toHaveCSS('width', '40px')
      await expect(avatar).toHaveCSS('height', '40px')
      await expect(avatar).toHaveCSS('border-radius', '50%')
      await expect(profile.locator('.upd-mine-profile-text .content-skeleton')).toHaveCount(2)
      await expect(overview.locator('.content-skeleton')).toHaveCount(4)
      expect(await overview.locator('.content-skeleton').evaluateAll(lines =>
        lines.every(line => line.clientHeight <= 24 && line.clientWidth <= 144))).toBe(true)
      expect((await overview.boundingBox())!.height).toBeLessThan(180)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      await page.screenshot({ path: `development/screenshots/me-polish/${width}-${theme}.png` })

      coldOverview.resolve(active)
      await expect(page.getByText('1 个有效', { exact: true })).toBeVisible()
      await page.getByRole('link', { name: '通知偏好' }).click()
      overviewResponse = warmOverview.promise
      const revalidation = page.waitForRequest('**/api/me/overview')
      await page.locator('.upd-mine-back').click()
      await revalidation
      await expect(page.getByText('1 个有效', { exact: true })).toBeVisible()
      await expect(page.locator('.upd-mine-skeleton')).toHaveCount(0)
      warmOverview.resolve(expired)
      await expect(page.getByText('1 个已过期', { exact: true })).toBeVisible()

      await page.locator('.upd-mine-overview-link').click()
      await expect(page.getByRole('link', { name: '测试套餐 有效' })).toBeVisible()
      await page.locator('.upd-mine-back').click()
      listResponse = warmList.promise
      const listRevalidation = page.waitForRequest('**/api/me/plans?*')
      await page.locator('.upd-mine-overview-link').click()
      await listRevalidation
      await expect(page.getByRole('link', { name: '测试套餐 有效' })).toBeVisible()
      await expect(page.locator('.upd-plan-skeleton')).toHaveCount(0)
      warmList.resolve(true)
      await expect(page.getByRole('link', { name: '测试套餐 已过期' })).toBeVisible()
    })
  }
}
