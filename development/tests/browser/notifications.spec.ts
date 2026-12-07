import { expect, test } from '@playwright/test'

const endpoint = '/api/admin/system/notifications'

test('lists and creates targets, generates rule controls and submits verification and test actions', async ({ page, baseURL }) => {
  const account = { username: 'admin', password: 'correct horse battery staple' }
  const headers = { origin: baseURL! }
  const setup = await page.request.post('/api/setup', { headers, data: { ...account, setupSecret: process.env.BOOTSTRAP_SECRET } })
  expect(setup.status()).toBe(201)
  expect((await page.request.post('/api/login', { headers, data: account })).status()).toBe(200)

  let connectionVerified = false
  let targetVerified = false
  await page.route('**' + endpoint + '**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const upstream = await route.fetch()
    if (path === endpoint && request.method() === 'GET') {
      const data = await upstream.json()
      const connections = data.connections.map((row: object) => ({ ...row, verified: connectionVerified }))
      const targets = data.targets.map((row: object) => targetVerified
        ? { ...row, verified_at: Date.now(), verified_connection_version: 1 } : row)
      return route.fulfill({ response: upstream, json: { ...data, connections, targets } })
    }
    // The local Worker has no Telegram credential. Keep the real API request and
    // simulate successful adapter outcomes in the browser after it responds.
    if (path.endsWith('/verify') && path.includes('/connections/')) {
      expect(upstream.status()).toBe(422)
      connectionVerified = true
    } else if (path.endsWith('/verify')) {
      expect(upstream.status()).toBe(409)
      targetVerified = true
    } else if (path.endsWith('/test')) {
      expect(upstream.status()).toBe(409)
    } else {
      return route.fulfill({ response: upstream })
    }
    return route.fulfill({ status: 200, json: { ok: true } })
  })

  // P2: the legacy Telegram notification section moved to the notification
  // center's advanced tab (old /system/notifications URL redirects there).
  await page.goto('/system/notifications')
  await expect(page).toHaveURL(/\/notifications\/advanced$/)
  await expect(page.getByRole('table').filter({ hasText: '暂无接收目标' })).toBeVisible()
  await expect(page.getByRole('checkbox', { name: '启用正式通知' })).not.toBeChecked()

  await page.getByRole('button', { name: '渠道连接', exact: true }).click()
  await page.getByLabel('连接名称').fill('Telegram QA')
  await page.getByLabel('Worker Secret 名称').fill('TELEGRAM_BOT_NOT_CONFIGURED')
  await page.getByRole('button', { name: '添加连接' }).click()
  await page.getByRole('button', { name: '验证 Bot' }).click()
  await expect(page.getByText('已验证', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: '接收目标', exact: true }).click()
  await page.getByLabel('目标名称').fill('测试聊天')
  await page.getByLabel('Telegram 聊天 ID').fill('-42')
  await page.getByRole('button', { name: '添加目标' }).click()
  await expect(page.getByRole('heading', { name: '测试聊天' })).toBeVisible()
  await expect(page.getByRole('checkbox', { name: '启用目标' })).not.toBeChecked()
  await expect(page.getByRole('button', { name: '发送测试' })).toBeDisabled()
  await page.getByRole('button', { name: '验证目标' }).click()
  await page.getByRole('button', { name: '发送测试' }).click()
  await expect(page.getByText('测试消息已发送')).toBeVisible()

  const subscription = page.locator('details').filter({ hasText: 'subscription.fetch' })
  await subscription.locator('summary').click()
  await subscription.getByLabel('结果筛选').click()
  await expect(subscription.getByRole('option')).toHaveText(['全部', 'returned', 'empty', 'not_modified', 'denied', 'failed'])
  await subscription.getByRole('option', { name: '全部', exact: true }).click()
  await subscription.getByLabel('发送方式').click()
  await subscription.getByRole('option', { name: '摘要（待支持）', exact: true }).click()
  await expect(subscription.getByLabel('摘要周期（分钟）')).toBeVisible()
  await subscription.getByLabel('消息模板').fill('结果 {{outcome}}')
  await expect(subscription.getByText('预览　结果 returned')).toBeVisible()

  await page.getByRole('button', { name: '返回目标列表' }).click()
  await expect(page.getByRole('row', { name: /测试聊天/ })).toContainText('Telegram')
  await page.getByRole('button', { name: '投递记录' }).click()
  await expect(page.getByRole('table').filter({ hasText: '暂无投递记录' })).toBeVisible()
})
