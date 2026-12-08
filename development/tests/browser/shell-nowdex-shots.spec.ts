import { expect, test, type Page } from '@playwright/test'

// PC 端应用壳（Nowdex 结构重做）核对截图：总览 / 系统设置 / 通知中心 × 亮/暗，
// 1440×900 视口。用于与 nowdex-reference.png 逐项对照：侧栏独立底色与右侧分隔、
// 分组小标题、选中项 pill + 橙色左侧指示条、顶栏层级（白色表面底、加大标题）。
// 输出目录由 SHELL_NOWDEX_SHOT_DIR 控制，默认 development/screenshots/shell-nowdex/。
const shotDir = process.env.SHELL_NOWDEX_SHOT_DIR || 'development/screenshots/shell-nowdex'

const adminPassword = 'correct horse battery staple'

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
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill(adminPassword)
  await page.getByRole('button', { name: '登录' }).click()
  await expect(page).toHaveURL(/\/dashboard$/)
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`PC shell on ${colorScheme} theme`, async ({ page }) => {
    test.setTimeout(60_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ colorScheme })
    // 管理端布局 JSON 首次登录时由 subpanel.theme 种入，深色需先写偏好。
    if (colorScheme === 'dark') {
      await page.addInitScript(() => {
        localStorage.setItem('subpanel.theme', 'dark')
        localStorage.setItem('subpanel:layout:guest:theme', 'dark')
      })
    }
    await loginAdmin(page)
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)

    await test.step(`shell contract on ${colorScheme}`, async () => {
      const shell = await page.locator('.app-layout.admin-layout').evaluate(element => {
        const style = (selector: string, pseudo?: string) => {
          const node = element.querySelector(selector)!
          const computed = getComputedStyle(node, pseudo)
          return {
            background: computed.backgroundColor,
            borderRight: computed.borderRightWidth,
            height: computed.height,
            fontSize: computed.fontSize,
            indicatorWidth: computed.width,
            indicatorColor: computed.backgroundColor,
          }
        }
        return {
          sidebar: style(':scope > .sidebar'),
          topbar: style(':scope > .workspace > .workspace-topbar'),
          title: style(':scope > .workspace > .workspace-topbar .topbar-page-title h1'),
          active: style(':scope > .sidebar .sidebar-nav a.active', '::before'),
          content: style(':scope > .workspace'),
          groups: [...element.querySelectorAll('.sidebar .nav-label')].map(node => node.textContent?.trim()),
        }
      })
      // 侧栏独立底色 + 右侧 1px 分隔（Nowdex 结构；亮 #EFEEE9 / 暗 #141310 token）
      const themes = {
        light: { sidebar: 'rgb(239, 238, 233)', topbar: 'rgb(255, 255, 255)', content: 'rgb(247, 247, 244)' },
        dark: { sidebar: 'rgb(20, 19, 16)', topbar: 'rgb(34, 33, 28)', content: 'rgb(26, 25, 21)' },
      } as const
      expect(shell.sidebar.background).toBe(themes[colorScheme].sidebar)
      expect(shell.sidebar.borderRight).toBe('1px')
      expect(shell.sidebar.background).not.toBe(shell.content.background)
      // 顶栏：表面色分层、48px 高、标题 18px
      expect(shell.topbar.background).toBe(themes[colorScheme].topbar)
      expect(shell.topbar.background).not.toBe(shell.content.background)
      expect(shell.topbar.height).toBe('48px')
      expect(shell.title.fontSize).toBe('18px')
      // 选中项：3px 橙色左侧指示条（SubPanel 主色，非 Nowdex 蓝）
      expect(shell.active.indicatorWidth).toBe('3px')
      expect(shell.active.indicatorColor).toBe('rgb(245, 78, 0)')
      // 分组小标题：管理 / 运营 / 系统（概览不分组）
      expect(shell.groups).toEqual(['管理', '运营', '系统'])
    })

    const routes = [
      { path: '/dashboard', name: 'dashboard', ready: page.getByRole('heading', { name: '管理员总览' }) },
      { path: '/system/registration', name: 'system-settings', ready: page.locator('#sys-domain-input') },
      { path: '/notifications/policies', name: 'notification-center', ready: page.getByRole('heading', { name: '通知中心' }) },
    ] as const
    for (const { path, name, ready } of routes) {
      await test.step(`${name} ${colorScheme}`, async () => {
        await page.goto(path)
        await expect(ready).toBeVisible()
        await page.screenshot({ path: `${shotDir}/${name}-${colorScheme}.png`, animations: 'disabled' })
      })
    }
  })
}
