import { expect, test } from '@playwright/test'

const endpoint = '/api/admin/notifications/deliveries'

test('filters, pages and retries notification deliveries', async ({ page, baseURL }) => {
  const account = { username: 'admin', password: 'correct horse battery staple' }
  const headers = { origin: baseURL! }
  const setup = await page.request.post('/api/setup', { headers, data: { ...account, setupSecret: process.env.BOOTSTRAP_SECRET } })
  expect([201, 409]).toContain(setup.status())
  expect((await page.request.post('/api/login', { headers, data: account })).status()).toBe(200)

  let retried = false
  await page.route(`**${endpoint}/delivery-2/retry`, async route => {
    expect(route.request().method()).toBe('POST')
    retried = true
    await route.fulfill({ json: { ok: true } })
  })
  await page.route(url => url.pathname === endpoint, async route => {
    const { searchParams } = new URL(route.request().url())
    const number = Number(searchParams.get('page'))
    const filtered = searchParams.get('status') === 'failed' && searchParams.get('channelId') === 'email'
    const items = filtered && !(number === 2 && retried) ? [{
      id: `delivery-${number}`, channel_id: 'email', status: 'failed', attempts: 3, max_attempts: 3,
      error: '临时错误', created_at: 0, recipient_id: `用户 ${number}`, event_key: '测试通知',
    }] : []
    await route.fulfill({ json: { items, total: filtered ? (retried ? 20 : 21) : 0, page: number, pageSize: 20 } })
  })

  await page.goto('/notifications/deliveries')
  await expect(page.getByText('暂无投递记录')).toBeVisible()
  await page.getByLabel('状态', { exact: true }).click()
  await page.getByRole('option', { name: '失败', exact: true }).click()
  await page.getByLabel('渠道', { exact: true }).click()
  await page.getByRole('option', { name: '邮件', exact: true }).click()
  await expect(page.getByRole('row', { name: /用户 1/ })).toBeVisible()
  await page.getByRole('button', { name: '下一页' }).click()
  await page.getByRole('row', { name: /用户 2/ }).getByRole('button', { name: '重试' }).click()
  await expect(page.locator('.sp-toast-message').getByText('已排队', { exact: true })).toBeVisible()
  await expect(page.getByText('暂无投递记录')).toBeVisible()
})
