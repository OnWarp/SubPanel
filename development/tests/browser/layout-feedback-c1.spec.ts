import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'

test.use({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })

test('C1 feedback preserves the activity title, filters and first row', async ({ page, baseURL }) => {
  const headers = { origin: baseURL! }
  const credentials = { username: 'admin', password: 'correct horse battery staple' }
  const setup = await page.request.post('/api/setup', {
    headers, data: { ...credentials, setupSecret: process.env.BOOTSTRAP_SECRET },
  })
  expect([201, 409]).toContain(setup.status())
  expect((await page.request.post('/api/login', { headers, data: credentials })).ok()).toBe(true)

  await page.route('**/api/admin/activity-events?*', route => route.fulfill({ json: {
    nextCursor: null,
    events: [{ id: 'c1-event', occurred_at: Date.UTC(2026, 11, 29), type: 'subscription.fetch',
      outcome: 'returned', subject_username: 'fixture', details: { subscriptionType: 'package', planName: '示例套餐' } }],
  } }))
  let finishSave!: () => void
  const saveResponse = new Promise<void>(resolve => { finishSave = resolve })
  await page.route('**/api/admin/activity-settings', async route => {
    if (route.request().method() === 'PUT') await saveResponse
    await route.fulfill({ json: { activity_log_enabled: true, activity_log_collect_ip: false } })
  })
  await page.goto('/activity-events')
  const title = page.getByRole('heading', { name: '操作记录', exact: true })
  const filters = page.locator('.activity-filters')
  const firstRow = page.locator('.activity-table tbody tr').first()
  await expect(firstRow).toContainText('fixture')
  const boxes = () => Promise.all([title, filters, firstRow].map(locator => locator.boundingBox()))
  const before = await boxes()
  await page.getByRole('button', { name: '设置', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '设置', exact: true })
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  const toast = page.locator('.sp-toast')
  await expect(toast).toHaveText('保存中')
  const during = await boxes()
  finishSave()
  await expect(dialog).toBeHidden()
  await expect(toast).toHaveText('记录设置已保存')
  const after = await boxes()
  for (const sample of [during, after]) {
    before.forEach((box, i) => {
      expect(box).not.toBeNull()
      expect(sample[i]).not.toBeNull()
      for (const axis of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(box![axis] - sample[i]![axis])).toBeLessThanOrEqual(1)
      }
    })
  }

  let failAudit = false
  await page.route('**/api/admin/audit-logs?*', route => failAudit
    ? route.fulfill({ status: 503, json: { error: { message: '本地测试故障' } } })
    : route.fulfill({ json: {
      logs: [{ id: 'c1-log', actor_user_id: 'admin', action: 'user.updated', target_type: 'user',
        target_id: 'usr_1', created_at: '2026-12-29', detail: '操作结果：失败' }],
      pagination: { pageCount: 1, total: 1 },
    } }))
  await page.goto('/audit-logs')
  const auditRow = page.locator('.audit-log-slot tbody tr').first()
  await expect(auditRow).toContainText('操作结果：失败')
  failAudit = true
  await page.getByLabel('操作', { exact: true }).fill('user')
  await expect(toast).toHaveText('无法加载日志')
  await expect(auditRow).toContainText('操作结果：失败')
  failAudit = false

  const shots = process.env.C1_SHOTS
  if (!shots) return
  await page.route('**/api/admin/system/domains', route => route.fulfill({ json: {
    panel: [], subscription: [], primaryPanelDomainId: null, primarySubscriptionDomainId: null, restrictionEnabled: false,
  } }))
  await mkdir(shots, { recursive: true })
  for (const [name, path, heading, ready] of [
    ['mitce', '/operations/providers', '上游', '暂无供应账户'],
    ['notifications', '/notifications/deliveries', '通知中心', '暂无投递记录'],
    ['distribution', '/operations/distribution', '订阅分发', '暂无域名'],
    ['activity', '/activity-events', '操作记录', 'fixture'],
    ['audit', '/audit-logs', '审计日志', 'user.updated'],
  ]) {
    await page.goto(path)
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible()
    await expect(page.getByText(ready, { exact: true }).first()).toBeVisible()
    await page.screenshot({ path: join(shots, `${name}-390-light.png`), animations: 'disabled' })
  }
  await page.goto('/notifications/deliveries')
  await expect(page.getByText('暂无投递记录', { exact: true })).toBeVisible()
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find(key => key.startsWith('subpanel:layout:admin:'))
    if (!key) throw new Error('Admin preferences have not loaded')
    const preferences = JSON.parse(localStorage.getItem(key)!)
    localStorage.setItem(key, JSON.stringify({ ...preferences, theme: 'dark' }))
  })
  await page.reload()
  await expect(page.getByText('暂无投递记录', { exact: true })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.screenshot({ path: join(shots, 'notifications-390-dark.png'), animations: 'disabled' })
})
