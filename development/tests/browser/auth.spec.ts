import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { seedRegisterVerification } from './verification-fixture'

const adminPassword = 'correct horse battery staple'

async function verifyAccountTheme(page: Page, menu: Locator, placement: string) {
  const group = menu.getByRole('group', { name: '主题' })
  const buttons = group.getByRole('button')
  await expect(buttons).toHaveText(['浅色', '深色', '跟随系统'])
  await expect(group.locator('button > svg[aria-hidden="true"]')).toHaveCount(3)
  await expect(page.locator('.workspace-topbar .theme-control, .admin-desktop-topbar .theme-control')).toHaveCount(0)

  for (const [name, mode] of [['深色', 'dark'], ['浅色', 'light'], ['跟随系统', 'dark']] as const) {
    await group.getByRole('button', { name, exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', mode)
    await expect(group.locator('button[aria-pressed=true]')).toHaveText(name)
    expect(await group.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)
    const shotDir = process.env.SUBPANEL_COLOR_MENU_SHOTS
    if (shotDir) {
      await page.screenshot({ path: join(shotDir, `${placement}-${name === '跟随系统' ? 'system' : mode}.png`), animations: 'disabled' })
    }
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.emulateMedia({ colorScheme: 'dark' })
}

test.describe.serial('SubPanel account shell', () => {
  test.beforeAll(async ({ request, baseURL }) => {
    const bootstrap = await request.get('/api/bootstrap')
    expect(bootstrap.ok()).toBe(true)
    if ((await bootstrap.json()).initialized) return
    const setup = await request.post('/api/setup', {
      headers: { origin: new URL(baseURL!).origin },
      data: {
        username: 'admin', password: adminPassword,
        setupSecret: process.env.BOOTSTRAP_SECRET,
      },
    })
    expect(setup.status()).toBe(201)
  })

  test('applies system theme before the app renders and persists a manual choice', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    // Phase 6: the default theme is light, so following the OS needs an
    // explicit saved 'system' preference. Seed it only when absent:
    // addInitScript runs on every navigation, and this test later picks a
    // manual theme and reloads — an unconditional seed would clobber it.
    await page.addInitScript(() => {
      if (!localStorage.getItem('subpanel.theme')) localStorage.setItem('subpanel.theme', 'system')
      if (!localStorage.getItem('subpanel:layout:guest:theme')) localStorage.setItem('subpanel:layout:guest:theme', 'system')
    })
    await page.goto('/')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.getByRole('button', { name: '主题' })).toBeVisible()

    await page.getByRole('button', { name: '主题' }).click()
    await page.getByRole('menuitem', { name: '浅色' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect.poll(() => page.evaluate(() => localStorage.getItem(window.subpanelTheme.guestKey))).toBe('light')

    await page.getByRole('button', { name: '主题' }).click()
    await page.getByRole('menuitem', { name: '跟随系统' }).click()
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect.poll(() => page.evaluate(() => document.documentElement.style.colorScheme)).toBe('light')
  })

  test('signs in and completes the account security flow', async ({ page }) => {
    await page.goto('/login')
    await page.getByLabel('用户名', { exact: true }).fill('admin')
    await page.getByLabel('密码', { exact: true }).fill(adminPassword)
    await page.getByRole('button', { name: '登录' }).click()
    await expect(page).toHaveURL(/\/admin$/)
    await expect(page.getByRole('navigation', { name: '主导航' }).getByRole('link').locator('span:not(.nav-count)')).toHaveText(['运营概览', '套餐管理', '用户管理', '上游供应', '节点目录', '运营管理', '操作与审计记录', '系统设置'])
    await expect(page.locator('.workspace-topbar')).toHaveCSS('min-height', '48px')
    await page.locator('.sidebar').getByLabel('admin，管理员账号菜单').click()
    await page.getByRole('link', { name: '个人中心' }).click()
    await expect(page).toHaveURL(/\/account$/)
    await expect(page.getByRole('heading', { name: '个人中心' })).toBeVisible()

    await page.getByRole('button', { name: '修改密码' }).click()
    await page.getByLabel('当前密码').fill(adminPassword)
    await page.getByLabel('新密码', { exact: true }).fill('new correct horse password')
    await page.getByLabel('确认新密码').fill('new correct horse password')
    await page.getByRole('button', { name: '更新密码' }).click()
    await expect(page.getByRole('status')).toContainText('密码已更新')

    await page.locator('.sidebar').getByLabel('admin，管理员账号菜单').click()
    await page.getByRole('button', { name: '退出登录' }).click()
    await expect(page).toHaveURL(/\/login$/)
    await page.getByLabel('用户名', { exact: true }).fill('admin')
    await page.getByLabel('密码', { exact: true }).fill('new correct horse password')
    await page.getByRole('button', { name: '登录' }).click()
    await expect(page).toHaveURL(/\/admin$/)
    const restored = await page.request.post('/api/account/password', {
      headers: { origin: new URL(page.url()).origin },
      data: { currentPassword: 'new correct horse password', newPassword: adminPassword },
    })
    expect(restored.ok()).toBe(true)
    await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '用户管理', exact: true }).click()
    await expect(page).toHaveURL(/\/admin\/users$/)
  })

  test('creates an invited user, hides administrator navigation from that user, and disables the account', async ({ page }) => {
    await page.goto('/login')
    await page.getByLabel('用户名', { exact: true }).fill('admin')
    await page.getByLabel('密码', { exact: true }).fill(adminPassword)
    await page.getByRole('button', { name: '登录' }).click()
    await expect(page).toHaveURL(/\/admin$/)
    await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '用户管理', exact: true }).click()
    await expect(page).toHaveURL(/\/admin\/users$/)

    const origin = new URL(page.url()).origin
    const api = (path: string, data: unknown, method = 'POST') =>
      page.request.fetch(path, { method, data, headers: { origin } })
    expect((await api('/api/admin/system/registration', { mode: 'invite' }, 'PUT')).ok()).toBe(true)
    const invite = await api('/api/admin/invitations', { type: 'batch', count: 1 })
    expect(invite.status()).toBe(201)
    const { invitations: [{ code: inviteCode }] } = await invite.json()
    const email = 'invited-browser-user@example.com'
    const code = await seedRegisterVerification(email)
    const password = 'invited browser user password'
    const registered = await api('/api/register', {
      username: 'invited-browser-user', password, email, inviteCode, code,
    })
    expect(registered.status()).toBe(201)
    const { user } = await registered.json()
    await page.goto('/home')
    await expect(page).toHaveURL(/\/home$/)
    await expect(page.getByRole('link', { name: '用户管理', exact: true })).toHaveCount(0)
    await expect(page.locator('a[href="/admin/users"]')).toHaveCount(0)

    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    const userMenu = page.getByRole('navigation', { name: '账号菜单', exact: true })
    await page.locator('.sidebar .user-center summary').click()
    await verifyAccountTheme(page, userMenu, 'user-sidebar-1440')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('.mobile-user-center summary').click()
    await verifyAccountTheme(page, userMenu, 'user-avatar-390')
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.locator('.mobile-user-center summary').click()
    await expect(userMenu.getByRole('button', { name: '跟随系统' })).toHaveAttribute('aria-pressed', 'true')
    await page.setViewportSize({ width: 1440, height: 1000 })

    expect((await api('/api/login', { username: 'admin', password: adminPassword })).ok()).toBe(true)
    await page.goto('/users')
    const row = page.getByRole('row', { name: /invited-browser-user/u })
    await row.getByLabel('invited-browser-user 的操作').click()
    await row.getByRole('menuitem', { name: '停用账号', exact: true }).click()
    await expect(row.getByText('已停用')).toBeVisible()
    expect((await api('/api/login', { username: user.username, password })).status()).toBe(401)
  })

  test('shows the administrator navigation on a phone without horizontal page overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/login')
    await page.getByLabel('用户名', { exact: true }).fill('admin')
    await page.getByLabel('密码', { exact: true }).fill(adminPassword)
    await page.getByRole('button', { name: '登录' }).click()
    await page.getByRole('button', { name: '打开导航' }).click()
    await expect(page.getByRole('navigation', { name: '主导航' }).getByRole('link').locator('span:not(.nav-count)'))
      .toHaveText(['运营概览', '套餐管理', '用户管理', '上游供应', '节点目录', '运营管理', '操作与审计记录', '系统设置'])
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })

  test('switches and remembers the theme in all administrator avatar menus', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    await page.goto('/login')
    await page.getByLabel('用户名', { exact: true }).fill('admin')
    await page.getByLabel('密码', { exact: true }).fill(adminPassword)
    await page.getByRole('button', { name: '登录' }).click()
    await expect(page).toHaveURL(/\/admin$/)
    const menu = page.getByRole('navigation', { name: '管理员账号菜单' })

    await page.locator('.admin-account-sidebar summary').click()
    await verifyAccountTheme(page, menu, 'sidebar-1440')

    await menu.getByRole('button', { name: '顶部导航' }).click()
    const topbarAvatar = page.locator('.admin-account-topbar summary')
    await topbarAvatar.click()
    await verifyAccountTheme(page, menu, 'topbar-1440')

    await page.setViewportSize({ width: 390, height: 844 })
    const openMobileAccount = async () => {
      await page.getByRole('button', { name: '打开导航' }).click()
      await page.locator('.admin-drawer .admin-account summary').click()
    }
    await openMobileAccount()
    await verifyAccountTheme(page, menu, 'mobile-avatar-390')

    await menu.getByRole('button', { name: '浅色', exact: true }).click()
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await openMobileAccount()
    await expect(menu.getByRole('button', { name: '浅色', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await menu.getByRole('button', { name: '跟随系统' }).click()
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await openMobileAccount()
    await expect(menu.getByRole('button', { name: '跟随系统' })).toHaveAttribute('aria-pressed', 'true')
  })

  test('keeps both theme palettes readable and uses the near-black CTA', async ({ page }) => {
    const contrast = (foreground: string, background: string) => {
      const rgb = (hex: string) => [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255)
      const luminance = (hex: string) => {
        const [red, green, blue] = rgb(hex).map((value) => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue
      }
      const [bright, dark] = [luminance(foreground), luminance(background)].sort((left, right) => right - left)
      return (bright + 0.05) / (dark + 0.05)
    }

    const expected = {
      light: { canvas: '#fafafa', surface: '#ffffff', text: '#111111', muted: '#5c5c5c', primary: '#111111', contrast: '#ffffff' },
      dark: { canvas: '#131313', surface: '#1c1c1c', text: '#f0f0f0', muted: '#a6a6a6', primary: '#f0f0f0', contrast: '#131313' },
    } as const

    for (const preference of ['light', 'dark'] as const) {
      await page.goto('/login')
      await page.evaluate((value) => localStorage.setItem(window.subpanelTheme.guestKey, value), preference)
      await page.reload()
      await expect(page.locator('html')).toHaveAttribute('data-theme', preference)
      const colors = await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement)
        const read = (name: string) => style.getPropertyValue(name).trim().toLowerCase()
        return {
          canvas: read('--color-canvas'),
          surface: read('--color-surface'),
          text: read('--color-text'),
          muted: read('--color-text-muted'),
          primary: read('--color-primary'),
          contrast: read('--color-primary-contrast'),
        }
      })
      expect(colors).toEqual(expected[preference])
      expect(contrast(colors.text, colors.surface)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(colors.muted, colors.surface)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(colors.contrast, colors.primary)).toBeGreaterThanOrEqual(4.5)
    }
  })

  test('renders the authenticated shell without browser errors', async ({ page }) => {
    const errors: string[] = []
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    page.on('pageerror', (error) => errors.push(error.message))

    await page.goto('/login')
    await page.getByLabel('用户名', { exact: true }).fill('admin')
    await page.getByLabel('密码', { exact: true }).fill(adminPassword)
    await page.getByRole('button', { name: '登录' }).click()
    await expect(page).toHaveURL(/\/admin$/)
    await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '用户管理', exact: true }).click()
    await expect(page).toHaveURL(/\/admin\/users$/)
    await expect(page).toHaveTitle('SubPanel')
    await expect(page.locator('.workspace-topbar').getByRole('heading', { name: '用户管理', exact: true })).toBeVisible()
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    expect(errors).toEqual([])
  })

  test('does not turn a bootstrap failure into the first-run setup screen', async ({ page }) => {
    await page.route('**/api/bootstrap', (route) => route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'HEALTH_STATE_INVALID', message: '服务暂时不可用' } }),
    }))
    await page.goto('/')
    await expect(page.getByRole('alert')).toContainText('服务暂时不可用')
    await expect(page.getByRole('heading', { name: '初始化管理员' })).toHaveCount(0)
  })
})
