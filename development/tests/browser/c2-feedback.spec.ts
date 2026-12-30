import { expect, test } from '@playwright/test'

for (const width of [390, 768, 1280, 1920]) {
  test(`login fields keep their positions and distinguish failures at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    let attempts = 0
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname
      if (path === '/api/bootstrap') return route.fulfill({ json: { initialized: true, mailConfigured: true, user: null } })
      if (path === '/api/register/config') return route.fulfill({ json: { mode: 'open' } })
      if (path === '/api/login') {
        attempts++
        return attempts === 1
          ? route.fulfill({ status: 401, json: { error: { code: 'INVALID_CREDENTIALS', message: '用户名或密码错误' } } })
          : route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: '登录服务暂不可用' } } })
      }
      if (path === '/api/password/forgot' || path === '/api/password/reset') return route.fulfill({ json: {} })
      return route.fulfill({ status: 404, json: {} })
    })
    await page.goto('/login')
    await expect(page.getByRole('link', { name: '注册' })).toBeVisible()
    const submit = page.getByRole('button', { name: '登录', exact: true })
    const top = () => submit.evaluate(node => node.getBoundingClientRect().top)
    const start = await top()
    await submit.click()
    await expect(page.locator('#login-username')).toBeFocused()
    await expect(page.locator('#login-username')).toHaveAttribute('aria-invalid', 'true')
    expect(Math.abs(await top() - start)).toBeLessThanOrEqual(1)
    await page.locator('#login-username').fill('reader')
    await page.locator('#login-password').fill('local-test-password')
    await submit.click()
    await expect(page.locator('form [role="alert"]')).toHaveText('用户名或密码错误')
    expect(Math.abs(await top() - start)).toBeLessThanOrEqual(1)
    await submit.click()
    await expect(page.locator('.sp-toast-message')).toHaveText('登录服务暂不可用')
    await expect(page.locator('form [role="alert"]')).toHaveCount(0)
    await page.getByRole('button', { name: '忘记密码' }).click()
    await page.locator('#recovery-email').fill('reader@example.test')
    await page.getByRole('button', { name: '发送验证码' }).click()
    await page.locator('#recovery-code').fill('123456')
    await page.locator('#recovery-password').fill('local-new-password')
    await page.getByRole('button', { name: '重置密码' }).click()
    await expect(page.locator('.sp-toast-message').getByText('密码已重置', { exact: true })).toBeVisible()
    await expect(page.locator('#login-username')).toBeFocused()
  })
}

test('download preview closes the blank tab and reports a failed redirect', async ({ page }) => {
  await page.route('**/api/**', route => {
    const { pathname, search } = new URL(route.request().url())
    if (pathname === '/api/bootstrap') return route.fulfill({ json: {
      initialized: true, user: { id: 'fixture', username: 'fixture', role: 'admin', enabled: true },
    } })
    if (pathname === '/api/apps') return route.fulfill({ json: {
      downloadsEnabled: true,
      apps: [{ id: 'demo', name: '测试客户端', platforms: [
        { id: 'win', platform: 'windows', downloadUrl: 'https://example.test/download' },
      ] }],
    } })
    if (pathname === '/api/apps/demo' && search === '?download=win') return route.fulfill({ status: 503 })
    return route.fulfill({ status: 404, json: {} })
  })
  await page.goto('/apps')
  const popup = page.waitForEvent('popup')
  await page.getByRole('article').getByRole('link', { name: '下载', exact: true }).click()
  const tab = await popup
  await expect(page.locator('.sp-toast-error')).toContainText('无法发起下载')
  await expect.poll(() => tab.isClosed()).toBe(true)
  await expect(page.getByText('测试客户端')).toBeVisible()
})
