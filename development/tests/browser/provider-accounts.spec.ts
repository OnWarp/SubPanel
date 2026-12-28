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
  expect(account.autoProvisionEnabled).toBe(false)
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

  await page.getByRole('button', { name: '供应模板', exact: true }).click()
  await page.getByRole('button', { name: '新建模板' }).click()
  await page.getByLabel('模板名称').fill('本地测试模板')
  await page.getByLabel('每池槽位').fill('2')
  await page.getByLabel('每槽流量', { exact: true }).fill('1')
  await page.getByLabel('设备上限').fill('2')
  await page.getByLabel('候选地区', { exact: true }).fill('jp')
  await page.getByLabel('协议 ID', { exact: true }).fill('ss')
  await page.getByLabel('速率选项 ID', { exact: true }).fill('speed')
  await page.getByLabel('IP 选项 ID', { exact: true }).fill('ip')
  await page.getByLabel('资源池月预算（美分）').fill('500')
  await page.getByRole('button', { name: '保存模板' }).click()
  await expect(page.getByRole('heading', { name: '本地测试模板' })).toBeVisible()
  await expect(page.getByText(/预估月成本 \$5.00/)).toBeVisible()
  await page.getByRole('button', { name: '删除模板' }).click()
  await page.getByRole('button', { name: '确认操作' }).click()
  await expect(page.getByText('暂无供应模板')).toBeVisible()
  await page.getByRole('button', { name: '账户', exact: true }).click()

  await card.getByRole('button', { name: '删除账户' }).click()
  await page.getByRole('dialog', { name: '删除供应账户' }).getByRole('button', { name: '确认删除' }).click()
  await expect(card).toHaveCount(0)
})
