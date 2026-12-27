import { expect, test } from '@playwright/test'

test('fills the desktop workspace away from the selected navigation edge', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  const bootstrap = await (await page.request.get('/api/bootstrap')).json()
  if (!bootstrap.initialized) {
    const setup = await page.request.post('/api/setup', {
      headers: { origin: new URL(page.url()).origin },
      data: { username: 'admin', password: 'correct horse battery staple', setupSecret: process.env.BOOTSTRAP_SECRET },
    })
    expect(setup.ok()).toBe(true)
  }
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill('correct horse battery staple')
  await page.getByRole('button', { name: '登录' }).click()
  await expect(page).toHaveURL(/\/dashboard$/)
  const workspace = page.locator('.workspace')
  const main = page.locator('.workspace-content')
  const topbar = page.locator('.admin-desktop-topbar')
  const sidebar = page.locator('.sidebar')
  const shellGap = 12
  const maxContentWidth = 1080
  const routes = [
    { path: '/dashboard', name: 'dashboard', card: '.content-page[data-width="list"]', ready: page.getByRole('region', { name: '上次全局节点拉取' }) },
    { path: '/users', name: 'users', card: '.content-page[data-width="list"]', ready: page.getByRole('row', { name: /admin/i }) },
    { path: '/system/registration', name: 'settings', card: '.content-page[data-width="list"]', ready: page.getByRole("heading", { name: "注册设置", exact: true }) },
  ]

  for (const layout of ['sidebar', 'topbar'] as const) {
    if (layout === 'topbar') {
      await sidebar.getByLabel('admin，管理员账号菜单', { exact: true }).click()
      await page.getByRole('button', { name: '顶部导航', exact: true }).click()
      await expect(topbar).toBeVisible()
    }

    for (const { path, name, card, ready } of routes) {
      await page.goto(path)
      const surface = main.locator(card)
      await expect(surface).toBeVisible()
      await expect(ready).toBeVisible()
      await expect(page.locator('.workspace-topbar')).toHaveCSS('border-bottom-width', '1px')

      const workspaceBox = (await workspace.boundingBox())!
      const contentBox = (await main.boundingBox())!
      const cardBox = (await surface.boundingBox())!
      expect(workspaceBox.x + workspaceBox.width).toBe(1440 - shellGap)
      expect(workspaceBox.y + workspaceBox.height).toBe(900 - shellGap)
      const dimensions = await main.evaluate(element => {
        const style = getComputedStyle(element)
        return {
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
          paddingLeft: parseFloat(style.paddingLeft),
          paddingRight: parseFloat(style.paddingRight),
        }
      })
      const availableWidth = dimensions.clientWidth - dimensions.paddingLeft - dimensions.paddingRight
      const expectedWidth = Math.min(availableWidth, maxContentWidth)
      expect(cardBox.x).toBeCloseTo(contentBox.x + dimensions.paddingLeft + (availableWidth - expectedWidth) / 2, 0)
      expect(cardBox.width).toBeCloseTo(expectedWidth, 0)
      if (name === 'users') await expect(page.locator('.workspace-topbar').getByRole('navigation', { name: '用户管理子页' })).toBeVisible()
      if (name === 'settings') await expect(page.locator('.workspace-topbar').getByRole('navigation', { name: '系统设置导航' })).toBeVisible()
      expect(dimensions.scrollWidth).toBe(dimensions.clientWidth)

      if (layout === 'topbar') {
        const topbarBox = (await topbar.boundingBox())!
        expect(workspaceBox.x).toBe(shellGap)
        expect(workspaceBox.y).toBe(topbarBox.y + topbarBox.height + shellGap)
        await expect(topbar).toHaveCSS('border-bottom-width', '1px')
        await expect(topbar).toHaveCSS('border-top-left-radius', '16px')
        await expect(topbar).toHaveCSS('background-color', 'rgb(255, 255, 255)')
      } else {
        const sidebarBox = (await sidebar.boundingBox())!
        expect(workspaceBox.y).toBe(shellGap)
        expect(workspaceBox.x).toBe(sidebarBox.x + sidebarBox.width + shellGap)
      }

      await page.screenshot({ path: testInfo.outputPath(`${layout}-${name}.png`) })
      await testInfo.attach(`${layout}-${name}`, {
        path: testInfo.outputPath(`${layout}-${name}.png`),
        contentType: 'image/png',
      })
    }

    await page.setViewportSize({ width: 1440, height: 240 })
    await expect(main).toHaveCSS('overflow-y', 'auto')
    await main.hover()
    await page.mouse.wheel(0, 600)
    await expect.poll(() => main.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    await page.setViewportSize({ width: 1440, height: 900 })
  }
  await page.locator('.admin-account-topbar').getByLabel('admin，管理员账号菜单', { exact: true }).click()
  await page.getByRole('button', { name: '侧边栏', exact: true }).click()
  await expect(topbar).toBeHidden()

})
