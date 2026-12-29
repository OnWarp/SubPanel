import { expect, test } from '@playwright/test'

for (const width of [390, 767]) {
  test(`administrator mobile account menu at ${width}px`, async ({ page }) => {
    const password = 'correct horse battery staple'
    await page.setViewportSize({ width: 1024, height: 844 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/')
    const bootstrap = await (await page.request.get('/api/bootstrap')).json()
    if (!bootstrap.initialized) {
      const setup = await page.request.post('/api/setup', {
        headers: { origin: new URL(page.url()).origin },
        data: { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET },
      })
      expect(setup.ok()).toBe(true)
    }
    await page.goto('/login')
    await page.getByLabel('用户名', { exact: true }).fill('admin')
    await page.getByLabel('密码', { exact: true }).fill(password)
    await page.getByRole('button', { name: '登录' }).click()
    await expect(page).toHaveURL(/\/dashboard$/)
    await page.locator('.sidebar').getByLabel('admin，管理员账号菜单', { exact: true }).click()
    await page.getByRole('button', { name: '顶部导航', exact: true }).click()
    await expect(page.locator('.admin-desktop-topbar')).toBeVisible()

    await page.setViewportSize({ width, height: 390 })
    const trigger = page.getByRole('button', { name: '打开导航' })
    await trigger.click()
    const drawer = page.getByRole('navigation', { name: '主导航' })
    await expect(drawer.getByRole('link')).toHaveText(['概览', '套餐', '用户', '上游', '设置'])
    const account = page.locator('.admin-drawer').getByLabel('admin，管理员账号菜单', { exact: true })
    const menu = page.getByRole('navigation', { name: '管理员账号菜单' })
    await expect(account).toBeInViewport({ ratio: 1 })
    await account.click()
    await expect(menu.getByRole('link', { name: '账户安全' })).toBeVisible()
    await expect(menu.getByRole('group', { name: '主题' })).toBeVisible()
    await expect(menu.getByRole('button', { name: '退出登录' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(account).toBeFocused()
    await drawer.getByRole('link', { name: '设置' }).click()
    await expect(page).toHaveURL(/\/system\/registration$/)
    await expect(trigger).toBeFocused()
    await trigger.click()
    await expect(drawer.getByRole('link', { name: '设置' })).toHaveAttribute('aria-current', 'location')
    await expect(account).toBeInViewport({ ratio: 1 })
    await page.goBack()
    await trigger.click()
    await expect(drawer.getByRole('link', { name: '概览' })).toHaveAttribute('aria-current', 'page')

    await page.setViewportSize({ width: 768, height: 844 })
    await expect(page.locator('.admin-drawer')).toHaveCount(0)
    await expect(page.locator('.admin-desktop-topbar').getByRole('link')).toHaveText(['概览', '套餐', '用户', '上游', '设置'])
  })
}
