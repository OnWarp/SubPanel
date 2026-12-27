import { expect, test } from '@playwright/test'

test('settings share one header and old mail links reveal cards without hiding siblings', async ({ page, baseURL }) => {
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
    await expect(bar.locator('h1')).toHaveText('邮件设置')
    await expect(bar.locator('.section-tabs')).toHaveCount(1)
    await expect(page.locator('main .section-tabs')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: '到期提醒' })).toBeInViewport()
    for (const name of ['邮件服务', '邮件模板', '群发邮件']) {
      await expect(page.getByRole('heading', { name })).toBeVisible()
    }
    await expect(page.locator('#sys-mail-provider')).toBeVisible()
    const positions = await page.locator('#ops-mail-settings .sp-form-field').evaluateAll(rows =>
      rows.map(row => row.children[1].getBoundingClientRect().left))
    expect(positions.length).toBeGreaterThan(1)
    expect(Math.max(...positions) - Math.min(...positions)).toBeLessThanOrEqual(2)

    await bar.getByRole('link', { name: '注册设置' }).click()
    await expect(bar.locator('h1')).toHaveText('注册设置')
    const add = page.locator('.sys-domain-add')
    await expect(add).toBeVisible()
    const mode = page.locator('.sp-form-field:has(#sys-registration-mode) .sp-select-trigger')
    await expect(mode).toBeVisible()
    const field = (await mode.boundingBox())!
    const input = (await add.locator('input').boundingBox())!
    const button = (await add.locator('button').boundingBox())!
    expect(Math.abs(input.x - field.x)).toBeLessThanOrEqual(2)
    expect(Math.abs(button.x + button.width - field.x - field.width)).toBeLessThanOrEqual(2)
    expect(button.height).toBe(input.height)
    expect(button.y).toBe(input.y)
  }
})
