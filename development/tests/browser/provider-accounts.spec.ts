import { expect, test } from '@playwright/test'

test('manages Mitce accounts from operations on desktop and mobile', async ({ page }) => {
  const password = 'correct horse battery staple'
  const bootstrap = await (await page.request.get('/api/bootstrap')).json()
  if (!bootstrap.initialized) {
    const setup = await page.request.post('/api/setup', {
      headers: { origin: new URL((await page.request.get('/')).url()).origin },
      data: { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET },
    })
    expect(setup.ok()).toBe(true)
  }
  await page.goto('/operations/providers')
  await expect(page).toHaveURL(/\/login$/)
  await page.getByLabel('用户名', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/dashboard$/)
  await page.goto('/operations/distribution')
  const operations = page.getByRole('navigation', { name: '运营管理导航' })
  await operations.getByRole('link', { name: '上游供应' }).click()
  await expect(page.getByRole('heading', { name: '上游供应', exact: true })).toBeVisible()
  await expect(operations.getByRole('link', { name: '上游供应' })).toHaveAttribute('aria-current', 'page')

  const add = page.locator('section').filter({ has: page.getByRole('heading', { name: '添加 Mitce 账户' }) })
  await add.getByLabel('账户名称').fill('供应测试')
  const key = `akp_${'e'.repeat(64)}`
  await add.getByLabel('Mitce 金钥').fill(key)
  const saved = page.waitForResponse(response => response.url().endsWith('/api/admin/provider-accounts') && response.status() === 201)
  await add.getByRole('button', { name: '保存账户' }).click()
  const { account } = await (await saved).json()
  const card = page.locator('section').filter({ has: page.getByRole('heading', { name: '供应测试', exact: true }) })
  await expect(card.getByText('已配置 ••••eeee')).toBeVisible()
  await expect(card.getByLabel('Mitce 金钥')).toHaveValue('')
  await expect(add.getByLabel('Mitce 金钥')).toHaveValue('')

  const api = `**/api/admin/provider-accounts/${account.id}`
  await page.route(`${api}/test`, route => route.fulfill({
    json: { account: { ...account, status: 'connected', balanceMicroUsd: 1250000, workspaceCount: 2, lastTestMessage: '连接成功' } },
  }))
  await card.getByRole('button', { name: '测试连接' }).click()
  await expect(card.getByText('连接成功')).toBeVisible()
  await expect(card.getByText(/\$1\.25/)).toBeVisible()
  await expect(card.getByText('2', { exact: true })).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.route(`${api}/catalog`, route => route.fulfill({ json: { countries: [{ code: 'JP', name: '日本' }] } }))
  await page.route(`${api}/payg-rate`, route => route.fulfill({ json: { lowestRatePerGb: 12000 } }))
  await page.route(`${api}/catalog/countries/JP`, route => route.fulfill({
    json: { regions: [{ id: 'hidden-region-id', city: '东京', baseRate: 15000, available: true }] },
  }))
  await card.getByRole('button', { name: '查看目录' }).click()
  await expect(card.getByText('东京')).toBeVisible()
  await expect(card.getByText(/\$0\.015\/GB/)).toBeVisible()
  await expect(card.getByText('hidden-region-id')).toHaveCount(0)
  expect(await page.locator('body').evaluate(body => body.scrollWidth <= window.innerWidth)).toBe(true)

  await card.getByRole('button', { name: '删除账户' }).click()
  await page.getByRole('dialog', { name: '删除供应账户' }).getByRole('button', { name: '确认删除' }).click()
  await expect(card).toHaveCount(0)
})
