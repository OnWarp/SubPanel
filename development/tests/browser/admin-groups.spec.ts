import { expect, test } from '@playwright/test'

test('loads the Groups page without an error banner', async ({ page, baseURL }) => {
  const headers = { origin: new URL(baseURL!).origin }
  const password = 'correct horse battery staple'
  const username = 'admin'
  const bootstrap = await page.request.get('/api/bootstrap')
  expect(bootstrap.ok()).toBe(true)
  if (!(await bootstrap.json()).initialized) {
    const setup = await page.request.post('/api/setup', {
      headers, data: { username, password, setupSecret: process.env.BOOTSTRAP_SECRET },
    })
    expect(setup.status()).toBe(201)
  }
  const login = await page.request.post('/api/login', { headers, data: { username, password } })
  expect(login.ok()).toBe(true)

  const catalog = page.waitForResponse(response => new URL(response.url()).pathname === '/api/admin/catalog')
  const subscriptions = page.waitForResponse(response => new URL(response.url()).pathname === '/api/admin/subscriptions')
  await page.goto('/catalog/groups')
  expect((await catalog).ok()).toBe(true)
  expect((await subscriptions).ok()).toBe(true)
  const groups = page.getByRole('region', { name: '节点组', exact: true })
  await expect(groups.getByText('暂无分组', { exact: true })).toBeVisible()
  await expect(groups.getByRole('alert')).toHaveCount(0)
})
