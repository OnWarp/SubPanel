import { expect, test, type Page } from '@playwright/test'

// 移动端顶栏只有一个标题文字：首页展示网站名，其他页展示页面标题，
// 同一位置、同一字号字重；普通用户头像固定第一行右上角，胶囊选择器与标题同行靠右。
// 桌面端品牌在侧边栏，标题照常展示。

const user = { id: 'topbar-user', username: 'reader', email: 'reader@example.test', role: 'user', enabled: true }
const admin = { id: 'topbar-admin', username: 'admin', email: 'admin@example.test', role: 'admin', enabled: true }

async function mockApis(page: Page, account: typeof user) {
  await page.route('**/api/**', route => {
    const { pathname } = new URL(route.request().url())
    switch (pathname) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user: account } })
      case '/api/me/overview': return route.fulfill({ json: { user: account, plans: { active: 1 }, nodeCount: 4 } })
      case '/api/account/profile': return route.fulfill({ json: { user: account, avatar: { url: '/favicon.svg' }, session: null } })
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

async function measureTopbar(page: Page) {
  return page.evaluate(() => {
    const rect = (el: Element | null) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      return {
        text: el.textContent?.trim() ?? '', x: r.x, y: r.y, right: r.right, bottom: r.bottom,
        width: r.width, height: r.height, fontSize: cs.fontSize, fontWeight: cs.fontWeight,
      }
    }
    const topbar = document.querySelector('.workspace-topbar')
    const brandText = document.querySelector('.mobile-topbar-title')
    const heading = document.querySelector('.topbar-page-title h1')
    const headingVisible = !!heading && heading.getBoundingClientRect().width > 2
    return {
      topbar: rect(topbar),
      mode: topbar?.getAttribute('data-mobile-title'),
      brandText: rect(brandText),
      heading: headingVisible ? rect(heading) : null,
      headingText: heading?.textContent?.trim() ?? null,
      logo: rect(document.querySelector('.site-mobile-brand .brand-mark')),
      account: rect(document.querySelector('.workspace-topbar .mobile-user-center summary')),
      themeButtons: topbar?.querySelectorAll('.theme-control').length,
      capsule: rect(document.querySelector('.topbar-navigation-slot .section-tabs, .topbar-navigation-slot .sp-segmented')),
      search: rect(document.querySelector('.topbar-search-slot .sp-search')),
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }
  })
}

test.use({ reducedMotion: 'reduce' })

test('mobile user topbar shows the site name only on home and the page title elsewhere, same position and type', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockApis(page, user)

  await page.goto('/home')
  const topbar = page.locator('.workspace-topbar')
  await expect(topbar.locator('.mobile-topbar-title')).toHaveText('SubPanel')
  await expect(page.getByRole('link', { name: '打开订阅' })).toHaveCount(0)
  const home = await measureTopbar(page)
  expect(home.mode).toBe('brand')
  expect(home.heading).toBeNull()
  expect(home.headingText).toBe('首页')
  await page.screenshot({ path: testInfo.outputPath('mobile-home-390.png'), animations: 'disabled' })

  const titles = []
  for (const [path, title] of [['/notices', '公告'], ['/apps', '客户端下载'], ['/subscriptions', '我的订阅']] as const) {
    await page.goto(path)
    await expect(topbar.getByRole('heading', { name: title, exact: true })).toBeVisible()
    const m = await measureTopbar(page)
    expect(m.mode).toBe('page')
    expect(m.brandText).toBeNull()
    expect(m.heading?.text).toBe(title)
    titles.push(m)
    await page.screenshot({ path: testInfo.outputPath(`mobile-${path.slice(1)}-390.png`), animations: 'disabled' })
  }

  const all = [home, ...titles]
  const titleX = all.map(m => (m.brandText ?? m.heading)!.x)
  for (const x of titleX) expect(Math.abs(x - titleX[0])).toBeLessThanOrEqual(1)
  for (const m of all) {
    const title = (m.brandText ?? m.heading)!
    expect(title.fontSize).toBe('20px')
    expect(title.fontWeight).toBe('650')
    expect(m.logo?.width).toBe(30)
    // The user account stays in the first row at the right edge.
    expect(m.account!.y).toBeLessThan(m.topbar!.y + 16)
    expect(Math.abs(m.account!.right - (m.topbar!.right - 16))).toBeLessThanOrEqual(1)
    expect(m.themeButtons).toBe(0)
    expect(m.overflowX).toBeLessThanOrEqual(1)
  }
})

test('mobile admin topbar shows the site name on the overview and the page title on users and fills the settings slot alongside the drawer trigger', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockApis(page, admin)

  await page.goto('/dashboard')
  const topbar = page.locator('.workspace-topbar')
  await expect(topbar.locator('.mobile-topbar-title')).toHaveText('SubPanel')
  const dashboard = await measureTopbar(page)
  expect(dashboard.mode).toBe('brand')
  expect(dashboard.heading).toBeNull()
  expect(dashboard.headingText).toBe('运营概览')
  expect(dashboard.themeButtons).toBe(0)
  await page.screenshot({ path: testInfo.outputPath('mobile-dashboard-390.png'), animations: 'disabled' })

  await page.goto('/users')
  await expect(topbar.getByRole('heading', { name: '用户管理', exact: true })).toBeVisible()
  const users = await measureTopbar(page)
  expect(users.mode).toBe('page')
  expect(users.brandText).toBeNull()
  expect(Math.abs(users.heading!.x - dashboard.brandText!.x)).toBeLessThanOrEqual(1)
  expect(users.heading!.fontSize).toBe(dashboard.brandText!.fontSize)
  expect(users.heading!.fontWeight).toBe(dashboard.brandText!.fontWeight)
  expect(users.search).not.toBeNull()
  const actions = await page.locator('.usr-filter .content-toolbar-actions').boundingBox()
  expect(actions!.y).toBeGreaterThanOrEqual(users.search!.bottom)
  expect(actions!.x).toBeGreaterThanOrEqual(0)
  expect(actions!.x + actions!.width).toBeLessThanOrEqual(390)
  expect(users.themeButtons).toBe(0)
  expect(users.overflowX).toBeLessThanOrEqual(1)
  await page.screenshot({ path: testInfo.outputPath('mobile-users-390.png'), animations: 'disabled' })
  await page.goto('/operations/providers')
  await expect(topbar.locator('.sp-segmented')).toBeVisible()
  const upstream = await measureTopbar(page)
  expect(upstream.capsule!.y).toBeLessThan(upstream.heading!.bottom)
  expect(upstream.capsule!.bottom).toBeGreaterThan(upstream.heading!.y)
  expect(Math.abs(upstream.capsule!.right - (upstream.topbar!.right - 12))).toBeLessThanOrEqual(1)
  await page.goto('/system/agent')
  const track = topbar.locator('.section-tabs')
  await expect(track.locator('[aria-current]')).toHaveText('MCP')
  await expect(topbar.locator('.brand-mark, .mobile-user-center')).toHaveCount(0)
  expect(await topbar.locator('.admin-drawer-slot').boundingBox()).toMatchObject({ x: 12, width: 44, height: 44 })
  expect(await track.boundingBox()).toMatchObject({ x: 64, width: 314 })
  await expect(topbar.locator('h1')).toHaveText('MCP')
  expect((await measureTopbar(page)).heading).toBeNull()
  await page.setViewportSize({ width: 768, height: 844 })
  await expect(topbar.locator('.admin-drawer-slot')).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(topbar.locator('.admin-drawer-slot').getByRole('button', { name: '打开导航' })).toBeVisible()
  for (const label of ['MCP', '注册设置', '用户端设置']) {
    const link = track.getByRole('link', { name: label })
    if (label !== 'MCP') await link.click()
    await expect(link).toHaveAttribute('aria-current', 'page')
    const box = (await link.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(66)
    expect(box.x + box.width).toBeLessThanOrEqual(376)
  }
})

test('keeps the desktop home sidebar brand, page title and subscription CTA', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockApis(page, user)
  await page.goto('/home')

  await expect(page.locator('.sidebar-brand')).toBeVisible()
  await expect(page.locator('.workspace-topbar').getByRole('heading', { name: '首页', exact: true })).toBeVisible()
  const cta = page.getByRole('link', { name: '打开订阅' })
  await expect(cta).toBeVisible()
  await expect(page.locator('.site-mobile-brand')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('desktop-home-1440.png'), animations: 'disabled' })
})

for (const width of [390, 1440]) {
  test(`plan table stays in place below the toolbar during loading at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 })
    await mockApis(page, admin)
    let release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    await page.route('**/api/admin/plan-definitions?*', async route => {
      await ready
      await route.fulfill({ json: {
        plans: [{ id: 'demo', name: '示例套餐', duration_seconds: 86400, nodeCount: 1, userCount: 0, status: 'enabled' }],
        total: 1,
      } })
    })
    await page.goto('/plans')
    const row = page.locator('.sp-table tbody tr').first()
    await expect(row.locator('[data-label="名称"] .content-skeleton')).toBeVisible()
    const pager = page.locator('.sp-table-pagination')
    await expect(pager).toBeVisible()
    const before = await row.boundingBox()
    const pagerBefore = await pager.boundingBox()
    await page.screenshot({ path: testInfo.outputPath('loading.png') })
    release()
    await expect(row.getByText('示例套餐')).toBeVisible()
    const after = await row.boundingBox()
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      expect(Math.abs(after![key] - before![key]), key).toBeLessThanOrEqual(1)
    }
    expect(Math.abs((await pager.boundingBox())!.y - pagerBefore!.y)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: testInfo.outputPath('ready.png') })
  })
}
