import { expect, test, type Page } from '@playwright/test'
import { defaultHomeShortcuts } from '../../../shared/home-shortcuts'

const user = { id: 'home-reader', username: 'reader', email: 'reader@example.test', role: 'user', enabled: true }
const notices = [
  { id: 3, title: '服务维护通知', sortOrder: 0 },
  { id: 2, title: '节点更新通知', sortOrder: 1 },
  { id: 1, title: '使用说明更新', sortOrder: 1 },
]

const announcements = (page: Page) => page.getByRole('region', { name: '公告', exact: true })
const summary = (page: Page) => page.getByRole('region', { name: '服务摘要' })
const subscriptions = (page: Page) => summary(page).getByRole('button', { name: /有效订阅.*2/ })
const nodes = (page: Page) => summary(page).getByRole('button', { name: /可用节点.*3/ })

async function mockHome(page: Page, homeNotices = notices) {
  await page.route('**/api/**', route => {
    const { pathname } = new URL(route.request().url())
    switch (pathname) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user } })
      case '/api/me/overview': return route.fulfill({ json: { user, plans: { active: 2 }, nodeCount: 3 } })
      case '/api/account/profile': return route.fulfill({ json: { user, avatar: { url: '' }, session: null } })
      case '/api/notices': return route.fulfill({ json: { notices: homeNotices, total: homeNotices.length } })
      case '/api/me/subscriptions': return route.fulfill({ json: { packages: [
        { instanceId: 'instance-a', name: '套餐 A', activationStatus: 'pending', status: 'pending', expiresAt: null },
      ] } })
      case '/api/me/home-shortcuts': return route.fulfill({ json: { items: defaultHomeShortcuts } })
      case '/api/user/navigation': return route.fulfill({ json: { items: ['home', 'subscriptions', 'me'] } })
      case '/api/apps': return route.fulfill({ json: { downloadsEnabled: true, apps: [] } })
      case '/api/kb': return route.fulfill({ status: 403, json: {} })
      default: return route.fulfill({ status: 404, json: {} })
    }
  })
}

test.use({ reducedMotion: 'reduce' })

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 1000 }]) {
  test.describe(`${viewport.width}px`, () => {
    test.use({ viewport })

    test('places notices above the two equal-width stats and preserves their destinations', async ({ page }) => {
      await mockHome(page)
      await page.goto('/home')
      await expect(announcements(page).getByRole('list').getByRole('link')).toHaveText(notices.map(notice => notice.title))
      await expect(subscriptions(page)).toBeVisible()
      await expect(nodes(page)).toBeVisible()

      const noticeBox = await announcements(page).boundingBox()
      const summaryBox = await summary(page).boundingBox()
      const stats = summary(page).locator('.identity-stats')
      const grid = await stats.boundingBox()
      const left = await stats.locator('.object-card').filter({ has: page.getByRole('button', { name: /有效订阅/ }) }).boundingBox()
      const right = await stats.locator('.object-card').filter({ has: page.getByRole('button', { name: /可用节点/ }) }).boundingBox()
      if (!noticeBox || !summaryBox || !grid || !left || !right) throw new Error('Expected visible homepage sections and stats')

      expect(noticeBox.y + noticeBox.height).toBeLessThan(summaryBox.y)
      expect(Math.max(left.y, right.y)).toBeLessThan(Math.min(left.y + left.height, right.y + right.height))
      const midpoint = grid.x + grid.width / 2
      const gap = right.x - (left.x + left.width)
      expect(gap).toBeGreaterThanOrEqual(0)
      expect(Math.abs(left.x - grid.x)).toBeLessThanOrEqual(2)
      expect(Math.abs(right.x + right.width - (grid.x + grid.width))).toBeLessThanOrEqual(2)
      expect(Math.abs(left.x + left.width + gap / 2 - midpoint)).toBeLessThanOrEqual(2)
      expect(Math.abs(left.width - (grid.width - gap) / 2)).toBeLessThanOrEqual(2)
      expect(Math.abs(right.width - (grid.width - gap) / 2)).toBeLessThanOrEqual(2)

      await subscriptions(page).click()
      await expect(page).toHaveURL(/\/subscriptions$/)
      await page.goto('/home')
      await nodes(page).click()
      await expect(page).toHaveURL(/\/nodes$/)
    })

    for (const colorScheme of ['light', 'dark'] as const) {
      test(`captures home in ${colorScheme} mode`, async ({ page }) => {
        await page.emulateMedia({ colorScheme })
        // Phase 6: the default theme is light; seed an explicit dark
        // preference so this test keeps asserting the dark rendering.
        if (colorScheme === 'dark') {
          await page.addInitScript(() => {
            localStorage.setItem('subpanel.theme', 'dark')
            localStorage.setItem('subpanel:layout:guest:theme', 'dark')
          })
        }
        await mockHome(page)
        await page.goto('/home')
        await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
        await expect(announcements(page).getByRole('list').getByRole('link')).toHaveCount(notices.length)
        await expect(subscriptions(page)).toBeVisible()
        await expect(nodes(page)).toBeVisible()
        await expect(page.getByRole('region', { name: '需要处理的事' })).toBeVisible()
        await expect(page.getByRole('navigation', { name: '快捷入口' })).toBeVisible()
        const revision = process.env.HOME_TOP_NOTICES_SCREENSHOT_BEFORE === '1' ? 'before' : 'after'
        await page.screenshot({
          path: `development/screenshots/home-top-notices-split-stats/${revision}-home-${viewport.width}-${colorScheme}.png`,
          fullPage: true,
          animations: 'disabled',
        })
      })
    }
  })
}

test('omits the notices section when the notices request succeeds with an empty list', async ({ page }) => {
  const pageErrors: Error[] = []
  page.on('pageerror', error => pageErrors.push(error))
  await mockHome(page, [])
  const noticesResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/notices')
  await page.goto('/home')
  const response = await noticesResponse
  expect(response.ok()).toBe(true)
  expect(await response.json()).toEqual({ notices: [], total: 0 })
  await expect(subscriptions(page)).toBeVisible()
  await expect(announcements(page)).toHaveCount(0)
  expect(pageErrors).toEqual([])
})
