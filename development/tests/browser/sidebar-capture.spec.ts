import { expect, test } from '@playwright/test'

test('capture sidebar and account', async ({ page, baseURL }) => {
  const shotDir = process.env.SIDEBAR_SHOTS
  test.skip(!shotDir, 'Set SIDEBAR_SHOTS to capture review images')
  test.setTimeout(120_000)
  const password = 'correct horse battery staple'
  const origin = new URL(baseURL!).origin
  const bootstrap = await (await page.request.get('/api/bootstrap')).json()
  if (!bootstrap.initialized) {
    expect((await page.request.post('/api/setup', { headers: { origin }, data: { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET } })).ok()).toBe(true)
  }
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录' }).click()
  await expect(page).toHaveURL(/\/admin$/)
  const shot = async (name: string, width: number) => {
    await page.locator('h1').first().waitFor()
    await expect(page.getByRole('navigation', { name: '面包屑' })).toHaveCount(0)
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: `${shotDir}/after-${name}-${width}.png`, animations: 'disabled' })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
  const drawer = page.locator('.admin-drawer')
  const openDrawer = async () => {
    await page.locator('[aria-controls]').filter({ visible: true }).and(page.getByRole('button', { name: /导航/ })).first().click()
    await expect(drawer).toBeVisible()
  }
  for (const width of [1920, 1280, 768, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/admin')
    if (width === 390) await openDrawer()
    await shot('overview', width)
    if (width === 390 || width === 1280) {
      await expect(page.locator('.admin-account .admin-avatar').first()).toBeVisible()
      await page.locator('.admin-account summary:visible').click()
      await shot('avatar', width)
      await page.goto('/admin/account')
      await expect(page.getByText('当前会话', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '编辑显示名称' })).toBeVisible()
      await shot('account', width)
      await page.goto('/admin/settings/mail')
      await expect(page.getByRole('group', { name: '邮件服务商' })).toBeVisible()
      await expect(page.getByRole('button', { name: '编辑验证码' })).toBeVisible()
      await shot('mail', width)
    }
  }
  {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto('/operations/notices?keep=1')
    await expect(page).toHaveURL(/\/admin\/notices\?keep=1$/)
    await expect(page.getByRole('link', { name: '公告', exact: true })).toHaveAttribute('aria-current', 'page')
    await shot('operations', 1280)
    await page.getByRole('button', { name: '收起侧栏' }).click()
    await shot('collapsed', 1280)
    await page.goto('/admin/notifications/channels')
    await expect(page.getByRole('region', { name: 'Telegram', exact: true })).toBeVisible()
    await shot('external-channels', 1280)
    await page.context().clearCookies()
    await page.goto('/login')
    await shot('public-login', 1280)
  }
})
