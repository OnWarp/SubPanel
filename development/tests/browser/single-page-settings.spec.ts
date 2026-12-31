import { expect, test } from '@playwright/test'

test('settings share one header and old mail links reach simplified settings', async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  const headers = { origin: new URL(baseURL!).origin }
  const credentials = { username: 'admin', password: 'correct horse battery staple' }
  const initialized = (await (await page.request.get('/api/bootstrap')).json()).initialized
  const login = await page.request.post(initialized ? '/api/login' : '/api/setup', {
    headers, data: initialized ? credentials : { ...credentials, setupSecret: process.env.BOOTSTRAP_SECRET },
  })
  expect(login.ok()).toBe(true)
  if (!initialized) expect((await page.request.post('/api/login', { headers, data: credentials })).ok()).toBe(true)

  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/system/mail?mailTab=reminder')
    const bar = page.locator('.workspace-topbar')
    await expect(bar.locator('h1')).toHaveText('系统设置')
    await expect(bar.locator('.section-tabs')).toHaveCount(1)
    await expect(page.locator('main .section-tabs')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: '到期提醒' })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: '群发邮件' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: '邮件设置' })).toHaveAttribute('aria-current', 'page')
    for (const name of ['邮件服务', '邮件模板']) {
      await expect(page.getByRole('heading', { name })).toBeVisible()
    }
    await expect(page.getByRole('group', { name: '邮件服务商', exact: true })).toBeVisible()
    const positions = await page.locator('#ops-mail-settings .sp-form-field:visible').evaluateAll(rows =>
      rows.map(row => row.children[1].getBoundingClientRect().left))
    expect(positions.length).toBeGreaterThan(1)
    expect(Math.max(...positions) - Math.min(...positions)).toBeLessThanOrEqual(2)

    await bar.getByRole('link', { name: '注册设置' }).click()
    await expect(bar.locator('h1')).toHaveText('系统设置')
    const add = page.locator('.sys-domain-add')
    await expect(add).toBeVisible()
    const mode = page.getByRole('group', { name: '注册模式', exact: true })
    await expect(mode).toBeVisible()
    const input = (await add.locator('input').boundingBox())!
    const button = (await add.locator('button').boundingBox())!
    expect(button.height).toBe(input.height)
    expect(button.y).toBe(input.y)
  }

  await page.goto('/admin/settings/mail')
  const service = page.getByRole('group', { name: '邮件服务商', exact: true })
  await service.getByRole('button', { name: 'Resend' }).click()
  await page.getByLabel('发件人', { exact: true }).fill('sender@example.test')
  const saved = page.waitForResponse(response => response.url().endsWith('/api/admin/system/mail') && response.request().method() === 'PUT')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  expect((await saved).ok()).toBe(true)
  await page.reload()
  await expect(service.getByRole('button', { name: 'Resend' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByLabel('发件人', { exact: true })).toHaveValue('sender@example.test')

  await page.route('**/api/admin/mail/test', async route => {
    expect(route.request().postDataJSON()).toEqual({ email: 'recipient@example.test' })
    await route.fulfill({ json: { ok: true, provider: 'resend' } })
  })
  await page.getByLabel('收件邮箱').fill('recipient@example.test')
  await page.getByRole('button', { name: '发送测试邮件' }).click()
  await expect(page.getByText('测试邮件已发送', { exact: true })).toBeVisible()

})
