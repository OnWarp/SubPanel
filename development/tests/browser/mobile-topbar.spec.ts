import { expect, test, type Page } from '@playwright/test'

// 页面标题在内容区内联渲染。移动端顶栏保留品牌，桌面端品牌在侧边栏。

const user = { id: 'topbar-user', username: 'reader', email: 'reader@example.test', role: 'user', enabled: true }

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

test('shows the mobile home topbar brand on the left and keeps the title inline without a subscription CTA', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockUserApis(page)
  await page.goto('/home')

  const topbar = page.locator('.workspace-topbar')
  const brand = topbar.locator('.site-mobile-brand')
  await expect(brand).toBeVisible()
  await expect(brand.locator('img.brand-mark')).toBeVisible()
  await expect(brand).toContainText('SubPanel')
  await expect(page.getByRole('link', { name: '打开订阅' })).toHaveCount(0)
  await expect(topbar.getByRole('heading', { name: '首页', exact: true })).toBeHidden()
  await expect(page.getByRole('main').getByRole('heading', { name: '首页', exact: true })).toBeVisible()

  const brandBox = await brand.boundingBox()
  const topbarBox = await topbar.boundingBox()
  expect(brandBox && topbarBox).toBeTruthy()
  expect(brandBox!.x - topbarBox!.x).toBeLessThanOrEqual(16)
  const theme = topbar.getByRole('button', { name: '主题' })
  const themeBox = await theme.boundingBox()
  expect(themeBox && brandBox).toBeTruthy()
  expect(brandBox!.x).toBeLessThan(themeBox!.x)

  await page.screenshot({ path: testInfo.outputPath('mobile-home-390.png'), fullPage: false, animations: 'disabled' })
})

test('shows the notice title inline and keeps the brand in the mobile topbar', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockUserApis(page)
  await page.goto('/notices')

  const topbar = page.locator('.workspace-topbar')
  await expect(page.getByRole('main').getByRole('heading', { name: '公告', exact: true })).toBeVisible()
  await expect(topbar.getByRole('heading', { name: '公告', exact: true })).toBeHidden()
  await expect(topbar.locator('.site-mobile-brand')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('mobile-titled-390.png'), fullPage: false, animations: 'disabled' })
})

test('shows the brand in the title position on mobile pages without a topbar title', async ({ page }, testInfo) => {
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
  await page.screenshot({ path: testInfo.outputPath('mobile-untitled-390.png'), fullPage: false, animations: 'disabled' })
})

test('keeps the desktop home sidebar brand and subscription CTA', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockUserApis(page)
  await page.goto('/home')

  await expect(page.locator('.sidebar-brand')).toBeVisible()
  const cta = page.getByRole('link', { name: '打开订阅' })
  await expect(cta).toBeVisible()
  await expect(page.locator('.site-mobile-brand')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('desktop-home-1440.png'), fullPage: false, animations: 'disabled' })
})
