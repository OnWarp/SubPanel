import { expect, test, type Page } from '@playwright/test'

const user = { id: 'member', username: 'member', role: 'user', enabled: true }
const dock = (page: Page) => page.getByRole('navigation', { name: '快捷导航', includeHidden: true })
const labels = ['我的套餐', '节点']
const oldItems = ['home', 'tickets', 'notices', 'nodes', 'me']

async function mockUser(page: Page, navigationStatus = 200, navigationItems = oldItems) {
  let navigationReads = 0
  await page.route('**/api/**', route => {
    switch (new URL(route.request().url()).pathname) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user } })
      case '/api/account/profile': return route.fulfill({ json: { user, avatar: { url: '/favicon.svg' }, session: null } })
      case '/api/user/navigation':
        navigationReads++
        return route.fulfill({ status: navigationStatus, json: { items: navigationItems } })
      case '/api/user/subscription/presentation': return route.fulfill({ json: { ownsInstances: true, importPlatforms: [] } })
      case '/api/me/plans': return route.fulfill({ json: { items: [], summary: { total: 0 } } })
      case '/api/me/shared-plans': return route.fulfill({ json: { items: [] } })
      case '/api/me/subscriptions': return route.fulfill({ json: { packages: [] } })
      case '/api/user/nodes': return route.fulfill({ json: { nodes: [], total: 0, hasActiveSubscription: false, regionOptions: [] } })
      case '/api/notices': return route.fulfill({ json: { notices: [] } })
      default: return route.fulfill({ status: 404, json: {} })
    }
  })
  return () => navigationReads
}

async function expectCurrent(page: Page, name: string, navigation = dock(page)) {
  await expect(page.locator('nav a[aria-current]')).toHaveCount(1)
  await expect(navigation.getByRole('link', { name, exact: true })).toHaveAttribute('aria-current', 'page')
}

test.describe('User mobile navigation', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: 'reduce' })

  test('opens the two canonical pages from the dock by touch and keyboard', async ({ page }) => {
    await mockUser(page)
    await page.goto('/')
    await expect(page).toHaveURL('/me/plans')
    await expect(dock(page).getByRole('link')).toHaveText(labels)
    await expectCurrent(page, '我的套餐')
    await dock(page).getByRole('link', { name: '节点' }).tap()
    await expect(page).toHaveURL('/nodes')
    await expectCurrent(page, '节点')
    await dock(page).getByRole('link', { name: '我的套餐' }).focus()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL('/me/plans')
  })

  test('replaces the former directory, module and support locations', async ({ page }) => {
    await mockUser(page)
    for (const path of ['/me', '/me/support', '/notices', '/tickets', '/tickets/tkt_1', '/kb', '/kb/article_1', '/apps']) {
      await page.goto(path)
      await expect(page).toHaveURL('/me/plans')
      await expectCurrent(page, '我的套餐')
      await expect(page.getByRole('navigation', { name: '常用功能' })).toHaveCount(0)
    }
  })

  test('ignores a previously published mobile configuration', async ({ page }) => {
    const reads = await mockUser(page)
    await page.goto('/me')
    await expect(dock(page).getByRole('link')).toHaveText(labels)
    expect(reads()).toBe(0)
  })

  test('ignores a cached navigation containing removed routes and old capability flags', async ({ page }) => {
    await mockUser(page)
    await page.addInitScript(items => {
      localStorage.setItem('subpanel:user-navigation:member', JSON.stringify({
        items, capabilities: { knowledge: true, downloads: true, nodes: false, subscriptions: false },
      }))
    }, oldItems)
    await page.goto('/home')
    await expect(dock(page).getByRole('link')).toHaveText(labels)
    await page.reload()
    await expect(dock(page).getByRole('link')).toHaveText(labels)
  })

  test('renders the fixed dock when the navigation endpoint would fail', async ({ page }) => {
    const reads = await mockUser(page, 500)
    await page.goto('/nodes')
    await expect(dock(page).getByRole('link')).toHaveText(labels)
    await expectCurrent(page, '节点')
    expect(reads()).toBe(0)
  })

  test('uses the same links in the desktop sidebar', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 844 })
    await mockUser(page)
    await page.goto('/me')
    await expect(dock(page)).toBeHidden()
    const sidebar = page.getByRole('navigation', { name: '主导航', exact: true })
    await expect(sidebar.getByRole('link')).toHaveText(labels)
    await expectCurrent(page, '我的套餐', sidebar)
  })
})

for (const width of [320, 767, 768, 1024]) {
  test('keeps both destinations within the ' + width + 'px viewport', async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockUser(page)
    await page.goto('/tickets/tkt_1')
    await expect(page).toHaveURL('/me/plans')
    if (width < 768) {
      await expect(dock(page)).toBeVisible()
      await expect(dock(page).getByRole('link')).toHaveText(labels)
      await expectCurrent(page, '我的套餐')
      expect(await dock(page).locator('a').evaluateAll(elements => {
        const boxes = elements.map(element => element.getBoundingClientRect())
        return boxes.every(box => box.left >= 0 && box.right <= innerWidth && box.top === boxes[0].top)
          && elements.every(element => element.scrollWidth <= element.clientWidth)
      })).toBe(true)
    } else {
      await expect(dock(page)).toBeHidden()
      const sidebar = page.getByRole('navigation', { name: '主导航', exact: true })
      await expect(sidebar.getByRole('link')).toHaveText(labels)
      await expectCurrent(page, '我的套餐', sidebar)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  })
}
