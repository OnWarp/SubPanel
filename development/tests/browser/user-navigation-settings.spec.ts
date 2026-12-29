import { expect, test, type Page } from '@playwright/test'

const userLabels = ['我的套餐', '节点']
const password = 'correct horse battery staple'

async function signIn(page: Page, username: string, secret = password) {
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill(username)
  await page.getByLabel('密码', { exact: true }).fill(secret)
  await page.getByRole('button', { name: '登录', exact: true }).click()
}

test('keeps the fixed dock across account switches and endpoint availability', async ({ page }) => {
  const users = ['first', 'second'].map(id => ({ id, username: id, role: 'user', enabled: true }))
  let user: (typeof users)[number] | null = users[0]
  let unavailable = true
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    switch (path) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user } })
      case '/api/login':
        user = users[1]
        return route.fulfill({ json: { user } })
      case '/api/account/logout':
        user = null
        return route.fulfill({ json: { ok: true } })
      case '/api/user/navigation':
        return unavailable ? route.abort() : route.fulfill({ json: { schemaVersion: 1, revision: 1, items: ['knowledge', 'downloads', 'me'] } })
      case '/api/apps':
        return route.fulfill({ json: { downloadsEnabled: user?.id === 'first', apps: [] } })
      case '/api/kb':
        return user?.id === 'first' ? route.fulfill({ json: { categories: [] } }) : route.fulfill({ status: 403, json: {} })
      default:
        return route.fulfill({ status: 404, json: {} })
    }
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/me')
  const dock = page.getByRole('navigation', { name: '快捷导航' }).getByRole('link')
  await expect(dock).toHaveText(userLabels)
  unavailable = false
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(dock).toHaveText(userLabels)

  await page.setViewportSize({ width: 1200, height: 900 })
  await page.locator('.sidebar .user-center summary').click()
  await page.getByRole('button', { name: '退出登录' }).click()
  await expect(page).toHaveURL(/\/login$/)
  await page.setViewportSize({ width: 390, height: 844 })
  await signIn(page, 'second')
  await expect(page).toHaveURL(/\/me\/plans$/)
  await expect(dock).toHaveText(userLabels)
})
