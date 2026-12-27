import { expect, test, type Page } from '@playwright/test'

// PC 端应用壳（Nowdex 结构重做）核对截图：总览 / 系统设置 / 通知中心 × 亮/暗，
// 1440×900 视口。用于与 nowdex-reference.png 逐项对照：侧栏独立底色与右侧分隔、
// 分组小标题、选中项 pill（无左侧指示条）、顶栏层级（白色表面底、加大标题）。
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
            content: computed.content,
            indicatorWidth: computed.width,
            indicatorColor: computed.backgroundColor,
          }
        }
        return {
          sidebar: style(':scope > .sidebar'),
          topbar: style(':scope > .workspace > .workspace-topbar'),
          title: style(':scope > .workspace > .workspace-topbar .topbar-page-title h1'),
          active: style(':scope > .sidebar .sidebar-nav a.active'),
          activeIndicator: style(':scope > .sidebar .sidebar-nav a.active', '::before'),
          content: style(':scope > .workspace'),
          groups: [...element.querySelectorAll('.sidebar .nav-label')].map(node => node.textContent?.trim()),
        }
      })
      // Edge 式内嵌壳：侧栏与工作区都是浮在壳层画布上的面板，
      // 工作区为表面色，顶栏是 85% 表面色的半透明层（color-mix）。
      const themes = {
        light: { sidebar: 'rgb(255, 255, 255)', topbar: 'color(srgb 1 1 1 / 0.85)', content: 'rgb(255, 255, 255)', primarySoft: 'rgb(239, 239, 239)' },
        dark: { sidebar: 'rgb(25, 25, 25)', topbar: 'color(srgb 0.109804 0.109804 0.109804 / 0.85)', content: 'rgb(28, 28, 28)', primarySoft: 'rgb(46, 46, 46)' },
      } as const
      expect(shell.sidebar.background).toBe(themes[colorScheme].sidebar)
      expect(shell.sidebar.borderRight).toBe('1px')
      expect(shell.content.background).toBe(themes[colorScheme].content)
      // 顶栏：半透明表面层、53px 高（36px 内容 + 上下 8px + 发丝边）、标题 26px
      expect(shell.topbar.background).toBe(themes[colorScheme].topbar)
      expect(shell.topbar.height).toBe('53px')
      expect(shell.title.fontSize).toBe('26px')
      // 选中项：保留中性浅底 pill，不再有左侧竖条伪元素
      expect(shell.active.background).toBe(themes[colorScheme].primarySoft)
      expect(shell.activeIndicator.content).toBe('none')
      // 分组小标题：管理 / 运营 / 系统（概览不分组）
      expect(shell.groups).toEqual(['管理', '运营', '系统'])
    })

    const routes = [
      { path: '/dashboard', name: 'dashboard', ready: page.getByRole('heading', { name: '管理员总览' }) },
      { path: '/system/registration', name: 'system-settings', ready: page.locator('#sys-domain-input') },
      { path: '/notifications/deliveries', name: 'notification-center', ready: page.getByRole('heading', { name: '通知中心' }) },
    ] as const
    for (const { path, name, ready } of routes) {
      await test.step(`${name} ${colorScheme}`, async () => {
        if (new URL(page.url()).pathname !== path) await page.goto(path, { waitUntil: 'domcontentloaded' })
        await expect(ready).toBeVisible({ timeout: 15_000 })
        await page.screenshot({ path: `${shotDir}/${name}-${colorScheme}.png`, animations: 'disabled' })
      })
    }
  })
}
