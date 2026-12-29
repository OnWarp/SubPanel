import { expect, test, type Locator, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { seedRegisterVerification } from './verification-fixture'

test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'light', reducedMotion: 'reduce' })

const adminPassword = 'correct horse battery staple'
const userPassword = 'mobile nav user password'
const adminEntries = [
  ['概览', '/dashboard', 'page'],
  ['节点管理', '/catalog/nodes', 'location'],
  ['套餐管理', '/plans', 'location'],
  ['用户管理', '/users', 'location'],
  ['操作记录', '/activity-events', 'page'],
  ['通知中心', '/notifications', 'page'],
  ['运营管理', '/delivery/tickets', 'location'],
  ['系统设置', '/system/registration', 'location'],
] as const

const linkByName = (nav: Locator, name: string) => nav.getByRole('link', { name, exact: true })
const trigger = (page: Page) => page.getByRole('button', { name: '打开管理菜单' })
const drawer = (page: Page) => page.getByRole('dialog', { name: '管理菜单', exact: true })

async function login(page: Page, username: string, password: string) {
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill(username)
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
}

async function loginAdmin(page: Page) {
  await page.goto('/')
  const bootstrap = await (await page.request.get('/api/bootstrap')).json()
  if (!bootstrap.initialized) {
    const setup = await page.request.post('/api/setup', {
      headers: { origin: new URL(page.url()).origin },
      data: { username: 'admin', password: adminPassword, setupSecret: process.env.BOOTSTRAP_SECRET },
    })
    expect(setup.ok()).toBe(true)
  }
  await login(page, 'admin', adminPassword)
  await expect(page).toHaveURL(/\/dashboard$/)
}

async function openDrawer(page: Page) {
  await expect(trigger(page)).toHaveAttribute('aria-expanded', 'false')
  await trigger(page).click()
  await expect(trigger(page)).toHaveAttribute('aria-expanded', 'true')
  await expect(drawer(page)).toBeVisible()
}

async function expectCurrentDomain(page: Page, label: string, current: 'location' | 'page') {
  await expect(drawer(page).locator('a[aria-current]')).toHaveCount(1)
  await expect(drawer(page).locator('a.active')).toHaveCount(1)
  const active = linkByName(drawer(page), label)
  await expect(active).toHaveAttribute('aria-current', current)
  await expect(active).toHaveClass('active')
}

test.describe('Administrator mobile navigation', () => {
  test.beforeEach(async ({ page }) => {
    await loginAdmin(page)
  })

  test('opens the eight ordered destinations and closes without adding history', async ({ page }) => {
    const historyLength = await page.evaluate(() => history.length)
    await openDrawer(page)
    await expect(drawer(page).getByRole('link')).toHaveText(adminEntries.map(([label]) => label))
    await expect(drawer(page)).toHaveAttribute('aria-modal', 'true')
    const close = drawer(page).getByRole('button', { name: '关闭' })
    const account = drawer(page).getByLabel('admin，管理员账号菜单', { exact: true })
    await expect(close).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(account).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(linkByName(drawer(page), '系统设置')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(account).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(close).toBeFocused()

    await close.click()
    await expect(drawer(page)).toBeHidden()
    await expect(trigger(page)).toBeFocused()
    await openDrawer(page)
    await page.mouse.click(page.viewportSize()!.width - 2, 25)
    await expect(drawer(page)).toBeHidden()
    await expect(trigger(page)).toBeFocused()
    await openDrawer(page)
    await page.keyboard.press('Escape')
    await expect(drawer(page)).toBeHidden()
    await expect(trigger(page)).toBeFocused()
    await openDrawer(page)
    await linkByName(drawer(page), '概览').click()
    await expect(drawer(page)).toBeHidden()
    await expect(trigger(page)).toBeFocused()
    await expect(page).toHaveURL(/\/dashboard$/)
    expect(await page.evaluate(() => history.length)).toBe(historyLength)
  })

  for (const [label, path, current] of adminEntries) {
    test(`navigates to ${path}, closes the drawer and highlights only ${label}`, async ({ page }) => {
      if (path === '/dashboard') await page.goto('/catalog/nodes')
      await openDrawer(page)
      const link = linkByName(drawer(page), label)
      await expect(link).toHaveAttribute('href', path)
      const activity = path === '/activity-events'
        ? page.waitForResponse(response => new URL(response.url()).pathname === '/api/admin/activity-events')
        : undefined
      await link.click()
      await expect(page).toHaveURL(url => url.pathname === path && !url.search && !url.hash)
      await expect(drawer(page)).toBeHidden()
      await expect(trigger(page)).toHaveAttribute('aria-expanded', 'false')
      await expect(page.getByRole('main')).toBeFocused()
      if (activity) {
        expect((await activity).ok()).toBe(true)
        await expect(page.getByRole('heading', { name: label, exact: true })).toBeVisible()
      }
      await openDrawer(page)
      await expectCurrentDomain(page, label, current)
    })
  }

  for (const [path, label, section, tab] of [
    ['/invites', '用户管理', '用户管理子页', '邀请'],
    ['/users/recycle-bin', '用户管理', '用户管理子页', '回收站'],
  ] as const) {
    test(`highlights the owning domain on direct entry to ${path}`, async ({ page }) => {
      await page.goto(path)
      await expect(page).toHaveURL(url => url.pathname === path)
      const tabs = page.getByRole('navigation', { name: section, exact: true })
      await expect(tabs).toHaveCount(0)
      await expect(page.getByRole('heading', { name: tab, exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '用户管理操作' })).toBeVisible()
      await openDrawer(page)
      await expectCurrentDomain(page, label, 'location')
      await page.reload()
      await openDrawer(page)
      await expectCurrentDomain(page, label, 'location')
    })
  }

  test('highlights the notification domain after closing a settings deep link', async ({ page }) => {
    await page.goto('/notifications/templates')
    const settings = page.getByRole('dialog', { name: '通知设置' })
    await expect(settings.getByRole('link', { name: '模板' })).toHaveAttribute('aria-current', 'page')
    await settings.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(page).toHaveURL('/notifications/deliveries')
    await expect(page.getByRole('navigation', { name: '通知中心导航' })).toHaveCount(0)
    await openDrawer(page)
    await expectCurrentDomain(page, '通知中心', 'page')
  })

  test('redirects the legacy user-navigation entry to the unified settings section', async ({ page }) => {
    await page.goto('/system/user-navigation')
    await expect(page).toHaveURL(/\/system\/user-settings#user-settings-navigation$/)
    const tabs = page.getByRole('navigation', { name: '运营管理导航', exact: true })
    await expect(tabs).toHaveCount(1)
    await expect(linkByName(tabs, '用户端设置')).toHaveAttribute('aria-current', 'page')
    await openDrawer(page)
    await expectCurrentDomain(page, '运营管理', 'location')
  })

  test('highlights the owning domain on plan and ticket details', async ({ page }) => {
    const now = new Date().toISOString()
    await page.route('**/api/admin/plan-definitions/plan_fixture', route => route.fulfill({
      json: {
        plan: {
          id: 'plan_fixture', name: '移动导航套餐', description: '', remark: null, note: '',
          duration_seconds: 86400, enabled: 1, archived_at: null, version: 1, status: 'enabled',
          nodeCount: 0, userCount: 0, instanceCount: 0,
          stats: { userCount: 0, instanceCount: 0, total: 0, active: 0, paused: 0, revoked: 0, expired: 0, pending: 0 },
          created_at: now, updated_at: now,
        },
      },
    }))
    await page.route('**/api/admin/tickets/1', route => route.fulfill({
      json: {
        ticket: {
          id: 1, userId: 'member', username: 'member', title: '移动导航工单', level: 0, status: 'open',
          createdAt: now, updatedAt: now, lastReplyBy: null, lastReplyAt: null,
        },
        replies: [],
      },
    }))

    await page.goto('/plans/plan_fixture')
    const planTabs = page.getByRole('navigation', { name: '套餐详情', exact: true })
    await expect(planTabs).toHaveCount(1)
    await expect(planTabs.locator('a[aria-current="page"]')).toHaveText('概览')
    await expect(page.getByRole('navigation', { name: '套餐管理导航' })).toHaveCount(0)
    await openDrawer(page)
    await expectCurrentDomain(page, '套餐管理', 'location')

    await page.goto('/delivery/tickets/1')
    await expect(page.getByRole('region', { name: '回复工单' })).toBeVisible()
    await expect(page.getByRole('navigation', { name: '运营管理导航' })).toHaveCount(0)
    await openDrawer(page)
    await expectCurrentDomain(page, '运营管理', 'location')
  })

  test('keeps the end of a long node list reachable', async ({ page }) => {
    const now = new Date().toISOString()
    const nodes = Array.from({ length: 20 }, (_, index) => ({
      id: `mobile-node-${index}`, protocol: 'ss', displayName: `Mobile node ${index + 1}`,
      server: `node-${index + 1}.example.com`, port: 8388, sourceIds: [],
      enabled: true, retained: false, order: index, updatedAt: now, createdAt: now,
    }))
    await page.route('**/api/admin/catalog', route => route.fulfill({
      json: { schemaVersion: 2, revision: 1, updatedAt: now, sources: [], nodes, groups: [] },
    }))
    await page.goto('/catalog/nodes')
    const main = page.getByRole('main')
    const section = main.getByRole('region', { name: '节点', exact: true })
    await expect(section.locator('tbody tr')).toHaveCount(20)
    const pagination = section.locator('.sp-table-pagination')
    await expect(pagination).not.toBeInViewport()
    await main.evaluate(element => { element.scrollTop = element.scrollHeight })
    await expect(pagination).toBeInViewport({ ratio: 1 })
  })

  for (const width of [320, 390, 767]) {
    test(`uses the mobile viewport at ${width}px and clears the modal at 768px`, async ({ page }) => {
      // The short viewport forces the drawer to scroll to its last entry.
      await page.setViewportSize({ width, height: 300 })
      const main = page.locator('main.workspace-content')
      await expect(page.locator('.nav-dock')).toHaveCount(0)
      await expect(page.locator('.app-layout')).not.toHaveAttribute('data-mobile-bar')
      await expect(main).toHaveCSS('padding-bottom', '72px')
      await expect.poll(() => main.evaluate(element => innerHeight - element.getBoundingClientRect().bottom))
        .toBe(0)
      await expect(trigger(page)).toHaveCSS('height', '44px')
      expect((await trigger(page).boundingBox())!.width).toBeGreaterThanOrEqual(44)

      await openDrawer(page)
      await expect(main).toHaveCSS('overflow-y', 'hidden')
      const body = drawer(page).locator('.sp-dialog-body')
      expect(await body.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
      const lastLink = linkByName(drawer(page), '系统设置')
      await lastLink.scrollIntoViewIfNeeded()
      await expect(lastLink).toBeInViewport({ ratio: 1 })

      for (const desktopWidth of [768, 1024]) {
        await page.setViewportSize({ width: desktopWidth, height: 844 })
        await expect(drawer(page)).toBeHidden()
        await expect(trigger(page)).toBeHidden()
        await expect(page.locator('.sidebar').getByRole('navigation', { name: '主导航' })).toBeVisible()
        await expect(main).toHaveCSS('overflow-y', 'auto')
      }

      await page.setViewportSize({ width, height: 844 })
      await expect(trigger(page)).toHaveAttribute('aria-expanded', 'false')
      await expect(drawer(page)).toBeHidden()
    })
  }
})

async function expectRounded(element: Locator, label: string, radiusPx: number) {
  await expect(element).toBeVisible()
  const radii = await element.evaluate((node) => {
    const style = getComputedStyle(node)
    return [
      style.borderTopLeftRadius, style.borderTopRightRadius,
      style.borderBottomLeftRadius, style.borderBottomRightRadius,
    ]
  })
  for (const corner of radii) {
    const parts = corner.split(' ')
    const horizontal = parts[0]
    const vertical = parts.length > 1 ? parts[1] : parts[0]
    expect.soft(Number.parseFloat(horizontal), label + ' corner radius').toBe(radiusPx)
    expect.soft(Number.parseFloat(vertical), label + ' corner radius').toBe(radiusPx)
  }
}

async function expectFlushDock(dock: Locator) {
  await expect(dock).toBeVisible()
  const layout = await dock.evaluate((node) => {
    const { left, right, bottom, height } = node.getBoundingClientRect()
    const links = Array.from(node.querySelectorAll('a'), (link) => link.getBoundingClientRect())
    return {
      left, right: innerWidth - right, bottom: innerHeight - bottom, height,
      verticalOverlap: Math.min(...links.map((link) => link.bottom)) - Math.max(...links.map((link) => link.top)),
    }
  })
  expect.soft(layout.left, 'dock flush left').toBe(0)
  expect.soft(layout.right, 'dock flush right').toBe(0)
  expect.soft(layout.bottom, 'dock flush bottom').toBe(0)
  expect.soft(layout.height, 'dock height 56').toBe(56)
  expect.soft(layout.verticalOverlap, 'navigation links share one row').toBeGreaterThan(0)
  await expect(dock).toHaveCSS('position', 'fixed')
  await expectRounded(dock, 'dock', 0)
}

async function expectActiveItem(dock: Locator, label: string) {
  const active = linkByName(dock, label)
  await expect(active).toHaveAttribute('aria-current', 'page')
  await expect(dock.getByRole('link').and(dock.locator('[aria-current]'))).toHaveCount(1)
  const fill = await active.evaluate((element) => {
    const color = getComputedStyle(element).backgroundColor
    const context = document.createElement('canvas').getContext('2d')!
    context.fillStyle = color
    context.fillRect(0, 0, 1, 1)
    return { color, alpha: context.getImageData(0, 0, 1, 1).data[3] }
  })
  expect.soft(fill.alpha, 'selected background is opaque').toBe(255)
  const inactive = await dock.getByRole('link').evaluateAll((links) =>
    links.filter((link) => !link.hasAttribute('aria-current'))
      .map((link) => getComputedStyle(link).backgroundColor))
  expect.soft(inactive, 'unselected links have a different background').not.toContain(fill.color)
  await expectRounded(active, 'selected item', 999)
}

test('ordinary user has four flush-bar links and a subtle selected item', async ({ page, browser, baseURL }) => {
  await loginAdmin(page)
  const headers = { Origin: new URL(baseURL!).origin }
  // Invite registration still requires an email verification code.
  const mode = await page.request.put('/api/admin/system/registration', {
    headers, data: { mode: 'invite' },
  })
  expect(mode.ok()).toBe(true)
  const invitations = await page.request.post('/api/admin/invitations', {
    headers, data: { type: 'batch', count: 1 },
  })
  expect(invitations.ok()).toBe(true)
  const inviteCode = (await invitations.json()).invitations[0].code as string
  expect(inviteCode).toBeTruthy()

  const username = `mobile-nav-${randomUUID().slice(0, 8)}`
  const email = `${username}@example.com`
  const code = await seedRegisterVerification(email)
  const userPage = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, colorScheme: 'light', reducedMotion: 'reduce' })
  try {
    const registered = await userPage.request.post('/api/register', {
      headers,
      data: {
        username,
        password: userPassword,
        email,
        inviteCode,
        code,
      },
    })
    expect(registered.status()).toBe(201)
    // Registration signs the new user in immediately; drop that session so
    // the explicit UI login below starts signed out, as the old flow did.
    await userPage.context().clearCookies()
    await login(userPage, username, userPassword)
    await expect(userPage).toHaveURL(/\/home$/)
    const dock = userPage.getByRole('navigation', { name: '快捷导航', exact: true })
    await expect.soft(dock.getByRole('link')).toHaveText(['首页', '订阅', '节点', '我的'])
    await expectFlushDock(dock)
    await linkByName(dock, '订阅').click()
    await expect(userPage).toHaveURL(/\/subscriptions$/)
    await expectActiveItem(dock, '订阅')
  } finally {
    await userPage.close()
  }
})
