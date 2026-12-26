import { expect, test, type Page } from '@playwright/test'

const adminPassword = 'correct horse battery staple'

async function login(page: Page, username: string, secret: string) {
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill(username)
  await page.getByLabel('密码', { exact: true }).fill(secret)
  await page.getByRole('button', { name: '登录', exact: true }).click()
}

async function signInAdmin(page: Page, baseURL: string) {
  const headers = { origin: new URL(baseURL).origin }
  if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
    expect((await page.request.post('/api/setup', {
      headers, data: { username: 'admin', password: adminPassword, setupSecret: process.env.BOOTSTRAP_SECRET },
    })).status()).toBe(201)
  }
  await login(page, 'admin', adminPassword)
  await expect(page).toHaveURL(/\/dashboard$/)
}

test.describe('stage 5: legacy entry migration', () => {
  test('legacy page entries jump to the matching unified-page section', async ({ page, baseURL }) => {
    test.setTimeout(90_000)
    await signInAdmin(page, baseURL!)
    // 旧入口改为跳转到对应分区 (already wired in stage 2, re-verified for §5).
    await page.goto('/system/user-navigation')
    await expect(page).toHaveURL(/\/system\/user-settings#user-settings-navigation$/)
    await expect(page.locator('#user-settings-navigation')).toBeVisible()

    await page.goto('/system/home-shortcuts')
    await expect(page).toHaveURL(/\/system\/user-settings#user-settings-home$/)
    await expect(page.locator('#user-settings-home')).toBeVisible()

    await page.goto('/system/user-settings?section=user-navigation')
    await expect(page).toHaveURL(/\/system\/user-settings#user-settings-navigation$/)
    await page.goto('/system/user-settings?tab=home-shortcuts')
    await expect(page).toHaveURL(/\/system\/user-settings#user-settings-home$/)
  })
})
