import { expect, test, type Page } from '@playwright/test'

const user = { id: 'member', username: 'member', role: 'user', enabled: true }
const dock = (page: Page) => page.locator('nav.nav-dock')
const directory = (page: Page) => page.getByRole('navigation', { name: '常用功能' })
const defaultLabels = ['首页', '订阅', '节点', '我的']
const fullDirectoryLinks = [
  ['首页', '/home'], ['订阅', '/subscriptions'], ['节点', '/nodes'], ['公告', '/notices'],
  ['工单', '/tickets'], ['知识库', '/knowledge'], ['下载', '/downloads'],
] as const
const defaultMobileDirectoryLinks = [
  ['公告', '/notices'], ['工单', '/tickets'], ['知识库', '/knowledge'], ['下载', '/downloads'],
] as const

// navigationItems: undefined leaves /api/user/navigation unpublished (404),
// null makes it fail (500), an array publishes that configuration.
async function mockUser(page: Page, available = true, navigationItems?: string[] | null) {
  await page.route('**/api/**', route => {
    switch (new URL(route.request().url()).pathname) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user } })
      case '/api/account/profile': return route.fulfill({ json: { user, avatar: { url: '' }, session: null } })
      case '/api/user/navigation':
        if (navigationItems === null) return route.fulfill({ status: 500, json: {} })
        if (navigationItems === undefined) return route.fulfill({ status: 404, json: {} })
        return route.fulfill({ json: { items: navigationItems } })
      case '/api/kb': return available ? route.fulfill({ json: { categories: [] } }) : route.fulfill({ status: 403, json: {} })
      case '/api/apps': return route.fulfill({ json: { downloadsEnabled: available, apps: [] } })
      case '/api/account/subscriptions': return route.fulfill({ json: { subscriptions: [] } })
      case '/api/user/nodes': return route.fulfill({ json: { nodes: [], total: 0, groupOptions: [], subscriptionOptions: [] } })
      case '/api/notices': return route.fulfill({ json: { notices: [], total: 0 } })
      case '/api/tickets': return route.fulfill({ json: { tickets: [], total: 0 } })
      default: return route.fulfill({ status: 404, json: {} })
    }
  })
}

async function expectCurrent(page: Page, name: string, navigation = dock(page)) {
  const current = page.locator('nav a[aria-current]')
  await expect(current).toHaveCount(1)
  await expect(navigation.getByRole('link', { name, exact: true })).toHaveAttribute('aria-current', 'page')
}

test.describe('User mobile navigation', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: 'reduce' })

  test('hides dock entries from the Mine directory and opens the rest', async ({ page }) => {
    test.setTimeout(90_000)
    await mockUser(page)
    await page.goto('/')
    await expect(page).toHaveURL(/\/home$/)
    await expect(dock(page).getByRole('link')).toHaveText(defaultLabels)
    await expectCurrent(page, '首页')
    await dock(page).getByRole('link', { name: '我的' }).tap()
    await expect(directory(page).getByRole('link')).toHaveText(defaultMobileDirectoryLinks.map(([label]) => label))

    for (const [label, path] of defaultMobileDirectoryLinks) {
      const link = directory(page).getByRole('link', { name: label, exact: true })
      await expect(link).toHaveAttribute('href', path)
      await link.focus()
      await page.keyboard.press('Enter')
      await expect(page).toHaveURL(url => url.pathname === path)
      await expectCurrent(page, defaultLabels.includes(label) ? label : '我的')
      await page.goBack()
      await expect(page).toHaveURL(/\/me$/)
    }

    for (const path of ['/tickets/tkt_1', '/me/notifications']) {
      await page.goto(path)
      await expectCurrent(page, '我的')
      await page.reload()
      await expectCurrent(page, '我的')
    }
  })

  test('hides conditional entries when access is denied or downloads are disabled', async ({ page }) => {
    await mockUser(page, false)
    const knowledge = page.waitForResponse('**/api/kb')
    const downloads = page.waitForResponse('**/api/apps')
    await page.goto('/me')
    expect((await knowledge).status()).toBe(403)
    expect(await (await downloads).json()).toMatchObject({ downloadsEnabled: false })
    await expect(directory(page).getByRole('link')).toHaveText(['公告', '工单'])
    await expect(page.getByRole('link', { name: '帮助与支持', exact: true })).toHaveCount(0)
    await page.goto('/me/support')
    await expect(page).toHaveURL(/\/me$/)
    await expect(directory(page).getByRole('link')).toHaveText(['公告', '工单'])
  })

  test('follows a custom dock configuration in the Mine directory', async ({ page }) => {
    await mockUser(page, true, ['home', 'tickets', 'notices', 'nodes', 'me'])
    await page.goto('/me')
    await expect(dock(page).getByRole('link')).toHaveText(['首页', '工单', '公告', '节点', '我的'])
    await expect(directory(page).getByRole('link')).toHaveText(['订阅', '知识库', '下载'])
    await directory(page).getByRole('link', { name: '订阅', exact: true }).tap()
    await expect(page).toHaveURL(/\/subscriptions$/)
    await expectCurrent(page, '我的')
  })

  test('keeps entries the dock drops when their module is stopped', async ({ page }) => {
    await mockUser(page, false, ['home', 'downloads', 'knowledge', 'nodes', 'me'])
    await page.goto('/me')
    await expect(dock(page).getByRole('link')).toHaveText(['首页', '节点', '我的'])
    await expect(directory(page).getByRole('link')).toHaveText(['订阅', '公告', '工单'])
  })

  test('falls back to the default dock filter when reading the navigation fails', async ({ page }) => {
    await mockUser(page, true, null)
    await page.goto('/me')
    await expect(dock(page).getByRole('link')).toHaveText(defaultLabels)
    await expect(directory(page).getByRole('link')).toHaveText(defaultMobileDirectoryLinks.map(([label]) => label))
  })

  test('keeps the full directory on desktop because there is no dock', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 844 })
    await mockUser(page)
    await page.goto('/me')
    await expect(dock(page)).toBeHidden()
    await expect(directory(page).getByRole('link')).toHaveText(fullDirectoryLinks.map(([label]) => label))
    const sidebar = page.getByRole('navigation', { name: '主导航', exact: true })
    await expect(sidebar.getByRole('link')).toHaveText(defaultLabels)
    await expectCurrent(page, '我的', sidebar)
  })
})

for (const width of [320, 767, 768, 1024]) {
  test(`five configured links respect the ${width}px viewport`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockUser(page)
    // Exercise the production resolver and shell with five entries before
    // Stage C introduces a configuration endpoint.
    await page.route(/\/shared\/user-mobile-navigation\.ts(?:\?|$)/, async route => {
      const response = await route.fetch()
      const source = await response.text()
      const defaultValue = /(?<=defaultUserMobileNavigation\s*=\s*)\[[^\]]+\]/
      expect(source).toMatch(defaultValue)
      await route.fulfill({
        response,
        body: source.replace(defaultValue, JSON.stringify(['home', 'tickets', 'notices', 'nodes', 'me'])),
      })
    })
    await page.goto('/tickets/tkt_1')
    const links = dock(page).locator('a')
    await expect(links).toHaveText(['首页', '工单', '公告', '节点', '我的'])
    if (width < 768) {
      await expect(dock(page)).toBeVisible()
      await expectCurrent(page, '工单')
      expect(await links.evaluateAll(elements => {
        const boxes = elements.map(element => element.getBoundingClientRect())
        return boxes.every(box => box.left >= 0 && box.right <= innerWidth && box.top === boxes[0].top)
          && elements.every(element => element.scrollWidth <= element.clientWidth)
      })).toBe(true)
    } else {
      await expect(dock(page)).toBeHidden()
      const sidebar = page.getByRole('navigation', { name: '主导航', exact: true })
      await expect(sidebar.getByRole('link')).toHaveText(defaultLabels)
      await expectCurrent(page, '我的', sidebar)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  })
}
