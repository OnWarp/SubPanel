import { expect, test } from '@playwright/test'
import { mkdirSync } from 'node:fs'

const shots = '/data/workspace/distribution-ops-shots'
mkdirSync(shots, { recursive: true })

test('distribution ops console: empty state, metrics, exception deep link', async ({ page }) => {
  const password = 'correct horse battery staple'
  const bootstrap = await (await page.request.get('/api/bootstrap')).json()
  if (!bootstrap.initialized) {
    const setup = await page.request.post('/api/setup', {
      headers: { origin: new URL((await page.request.get('/')).url()).origin },
      data: { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET },
    })
    expect(setup.ok()).toBe(true)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/operations/providers')
  await expect(page).toHaveURL(/\/login$/)
  await page.getByLabel('用户名', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/dashboard$/)

  // 接口未就绪（线 A 并行中）：人话空状态，无假数字，旧指标仍在
  await expect(page.getByRole('heading', { name: /分发概览/ })).toBeVisible()
  await expect(page.getByText(/暂无分发数据/)).toBeVisible()
  await expect(page.getByText(/暂无异常数据|暂无待处理异常/)).toBeVisible()
  await expect(page.getByRole('link', { name: /启用节点/ })).toBeVisible()
  await page.screenshot({ path: `${shots}/dashboard-empty-1440.png`, fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: `${shots}/dashboard-empty-390.png`, fullPage: true })
  await page.setViewportSize({ width: 1440, height: 900 })

  // 契约形状 mock：指标与异常队列
  await page.route('**/api/admin/distribution/overview', route => route.fulfill({
    json: {
      onSalePlans: 3, activeInstances: 12,
      pools: { total: 4, fillRate: 0.75, freeSlots: 2 },
      balanceMinor: 12345, monthCostMinor: 6789, monthRevenueMinor: null,
      exceptions: { pool_full: 1, low_balance: 1 },
    },
  }))
  await page.route('**/api/admin/distribution/exceptions', route => route.fulfill({
    json: [
      { type: 'low_balance', severity: 'warning', title: '供应账户余额偏低', detail: '余额不足一周预估成本', target: { kind: 'account', id: 'acc-1' }, actionLabel: '查看账户' },
      { type: 'pool_full', severity: 'critical', title: '供应池已满', detail: '没有空槽可分配', target: { kind: 'pool', id: 'pool-1' }, actionLabel: '查看供应池' },
    ],
  }))
  await page.reload()
  await expect(page.getByText('在售套餐')).toBeVisible()
  await expect(page.getByText('75%')).toBeVisible()
  await expect(page.getByText('¥123.45')).toBeVisible()
  await expect(page.getByText('¥67.89')).toBeVisible()
  // critical 排在 warning 前
  const rows = page.locator('.distribution-row')
  await expect(rows.first()).toContainText('供应池已满')
  await page.screenshot({ path: `${shots}/dashboard-metrics-1440.png`, fullPage: true })

  // 一键直达供应池并定位高亮
  await page.route('**/api/admin/provider-accounts', route => route.fulfill({
    json: { accounts: [{ id: 'acc-1', name: '测试账户', createdAt: '2026-12-29T00:00:00.000Z' }] },
  }))
  await page.route('**/api/admin/providers/templates', route => route.fulfill({ json: { templates: [] } }))
  await page.route('**/api/admin/providers/pools/pool-1', route => route.fulfill({
    json: {
      pool: {
        id: 'pool-1', templateId: 'tpl-1', workspaceNumber: null, status: 'active', billingMode: 'plan',
        slotCapacity: 2, slotsUsed: 2, fillRate: 1, allowanceBytes: 107374182400, usedBytes: 53687091200,
        monthlyCostCents: 500, renewStatus: 'auto', cycleEndAt: null,
      },
      slots: [],
    },
  }))
  await page.getByRole('link', { name: '查看供应池' }).click()
  await expect(page).toHaveURL(/\/operations\/providers\?tab=pool&focus=pool-1$/)
  await expect(page.locator('.supply-focus')).toBeVisible()
  await expect(page.locator('.supply-focus')).toContainText('槽位 2 / 2')
  await page.screenshot({ path: `${shots}/pool-focus-1440.png`, fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: `${shots}/pool-focus-390.png`, fullPage: true })
})
