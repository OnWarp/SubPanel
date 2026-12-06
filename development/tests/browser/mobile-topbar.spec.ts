import { expect, test, type Page } from '@playwright/test'

// 用户端移动端顶栏品牌规则（BRIEF-MOBILE-TOPBAR）：
// - 首页：品牌 logo + 名字在顶栏左侧，不显示标题，右上角无「打开订阅」
// - 其他有标题页面：顶栏只显示标题，不显示品牌
// - 无标题页面：品牌落在标题的位置
// - 桌面端首页保持侧边栏品牌与「打开订阅」按钮

const user = { id: 'topbar-user', username: 'reader', email: 'reader@example.test', role: 'user', enabled: true }
const shots = 'development/screenshots/mobile-topbar'

async function mockUserApis(page: Page) {
  await page.route('**/api/**', route => {
    const { pathname } = new URL(route.request().url())
    switch (pathname) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user } })
      case '/api/me/overview': return route.fulfill({ json: { user, plans: { active: 1 }, nodeCount: 4 } })
      case '/api/account/profile': return route.fulfill({ json: { user, avatar: { url: '/favicon.svg' }, session: null } })
      case '/api/notices': return route.fulfill({ json: { notices: [{ id: 1, title: '公告标题', sortOrder: 0 }], total: 1 } })
      case '/api/me/subscriptions': return route.fulfill({ json: { packages: [] } })
      case '/api/me/home-shortcuts': return route.fulfill({ json: { items: [] } })
      case '/api/user/navigation': return route.fulfill({ json: { items: ['home', 'subscriptions', 'nodes', 'me'] } })
      case '/api/apps': return route.fulfill({ json: { downloadsEnabled: true, apps: [] } })
      case '/api/kb': return route.fulfill({ status: 403, json: {} })
      default: return route.fulfill({ status: 404, json: {} })
    }
  })
}

test.use({ reducedMotion: 'reduce' })

test('shows the mobile home topbar brand on the left without the page title or CTA', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockUserApis(page)
  await page.goto('/home')

  const brand = page.locator('.site-mobile-brand')
  await expect(brand).toBeVisible()
  await expect(brand.locator('img.brand-mark')).toBeVisible()
  await expect(brand).toContainText('SubPanel')
  await expect(page.getByRole('link', { name: '打开订阅' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '首页' })).toBeHidden()

  const topbar = page.locator('.workspace-topbar')
  const brandBox = await brand.boundingBox()
  const topbarBox = await topbar.boundingBox()
  expect(brandBox && topbarBox).toBeTruthy()
  expect(brandBox!.x - topbarBox!.x).toBeLessThanOrEqual(16)
  const theme = topbar.getByRole('button', { name: '主题' })
  const themeBox = await theme.boundingBox()
  expect(themeBox && brandBox).toBeTruthy()
  expect(brandBox!.x).toBeLessThan(themeBox!.x)

  await page.screenshot({ path: `${shots}/mobile-home-390.png`, fullPage: false, animations: 'disabled' })
})

test('shows the title instead of the brand on mobile pages with a topbar title', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockUserApis(page)
  await page.goto('/notices')

  await expect(page.getByRole('heading', { name: '公告', exact: true })).toBeVisible()
  await expect(page.locator('.site-mobile-brand')).toBeHidden()
  await page.screenshot({ path: `${shots}/mobile-titled-390.png`, fullPage: false, animations: 'disabled' })
})

test('shows the brand in the title position on mobile pages without a topbar title', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockUserApis(page)
  await page.goto('/apps')

  const brand = page.locator('.site-mobile-brand')
  await expect(brand).toBeVisible()
  await expect(brand.locator('img.brand-mark')).toBeVisible()
  const topbar = page.locator('.workspace-topbar')
  const brandBox = await brand.boundingBox()
  const topbarBox = await topbar.boundingBox()
  expect(brandBox && topbarBox).toBeTruthy()
  expect(brandBox!.x - topbarBox!.x).toBeLessThanOrEqual(16)
  await page.screenshot({ path: `${shots}/mobile-untitled-390.png`, fullPage: false, animations: 'disabled' })
})

test('keeps the desktop home sidebar brand and subscription CTA', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockUserApis(page)
  await page.goto('/home')

  await expect(page.locator('.sidebar-brand')).toBeVisible()
  const cta = page.getByRole('link', { name: '打开订阅' })
  await expect(cta).toBeVisible()
  await expect(page.locator('.site-mobile-brand')).toHaveCount(0)
  await page.screenshot({ path: `${shots}/desktop-home-1440.png`, fullPage: false, animations: 'disabled' })
})
