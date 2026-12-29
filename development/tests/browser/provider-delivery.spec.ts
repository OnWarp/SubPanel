import { expect, test } from '@playwright/test'

test('shows supplier usage and the merged node list', async ({ page }) => {
  const user = { id: 'reader', username: 'reader', role: 'user', enabled: true, email: null }
  const plans = { total: 1, active: 1, pending: 0, expired: 0, disabled: 0, accessStatus: 'active' }
  await page.route('**/api/**', route => {
    switch (new URL(route.request().url()).pathname) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user } })
      case '/api/me/plans':
        return route.fulfill({ json: { summary: plans, nextCursor: null, items: [
          { instanceId: 'instance', name: '混合套餐', status: 'active', bucket: 'active', startsAt: 0, expiresAt: null, nodeCount: 2 },
        ] } })
      case '/api/me/distribution':
        return route.fulfill({ json: [{
          instanceId: 'instance', planName: '混合套餐', status: 'active', region: 'sg', regions: ['sg', 'jp'],
          usedGb: 25, trafficGb: 100,
        }] })
      case '/api/me/distribution/instance/region':
        expect(route.request().method()).toBe('POST')
        expect(route.request().postDataJSON()).toEqual({ region: 'jp' })
        return route.fulfill({ json: { message: '换地区申请已提交' } })
      case '/api/user/subscription/presentation':
        return route.fulfill({ json: { ownsInstances: true, importPlatforms: [] } })
      case '/api/me/subscriptions':
        return route.fulfill({ json: { plans, aggregate: { activeCount: 1, nodeCount: 2, domainConfigured: true, copyable: true },
          packages: [{ instanceId: 'instance', name: '混合套餐', status: 'active', nodeCount: 2, expiresAt: null,
            copyable: true, providerUsage: { usedBytes: 250, quotaBytes: 1000, capturedAt: Date.UTC(2026, 11, 1) } }] } })
      case '/api/user/nodes':
        return route.fulfill({ json: { hasActiveSubscription: true, total: 2, regionOptions: [{ id: 'jp', name: '日本' }, { id: 'sg', name: '新加坡' }],
          nodes: [
            { id: 'node_1', name: '静态节点', protocol: 'shadowsocks', regionLabel: 'jp', subscriptions: [] },
            { id: 'provider:slot:node', name: '供应节点', protocol: 'shadowsocks', regionLabel: 'sg', latencyMs: 17, subscriptions: [] },
          ] } })
      default: return route.fulfill({ status: 404, json: {} })
    }
  })

  await page.goto('/subscriptions')
  await expect(page).toHaveURL('/me/plans')
  const card = page.getByRole('article', { name: '混合套餐' })
  await expect(card).toContainText('25 GB / 100 GB')
  await expect(card.getByRole('progressbar', { name: '流量用量' })).toHaveAttribute('aria-valuenow', '25')
  await card.getByRole('button', { name: '更多操作' }).click()
  await card.getByRole('button', { name: '换地区' }).click()
  const dialog = page.getByRole('dialog', { name: '换地区' })
  await dialog.getByRole('combobox', { name: '目标地区' }).click()
  await dialog.getByRole('option', { name: '日本' }).click()
  await dialog.getByRole('button', { name: '申请换地区' }).click()
  await expect(dialog.getByText('换地区申请已提交')).toBeVisible()
  await dialog.getByRole('button', { name: '完成' }).click()
  await expect(page).toHaveURL('/me/plans')
  await page.goto('/nodes')
  await expect(page.getByText('静态节点', { exact: true })).toBeVisible()
  await expect(page.getByText('供应节点', { exact: true })).toBeVisible()
  const table = page.getByRole('table')
  await expect(table.locator('tr').filter({ hasText: '静态节点' }).locator('td[data-label="延迟"]')).toHaveText('—')
  await expect(table.locator('tr').filter({ hasText: '供应节点' }).locator('td[data-label="延迟"]')).toHaveText('17 ms')
})

test('selects the activation region and refreshes the card on the same page', async ({ page }) => {
  const user = { id: 'reader', username: 'reader', role: 'user', enabled: true }
  let activated = false
  await page.route('**/api/**', route => {
    switch (new URL(route.request().url()).pathname) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user } })
      case '/api/me/plans':
        return route.fulfill({ json: {
          summary: { total: 1 }, nextCursor: null,
          items: [{ instanceId: 'instance', name: '待激活套餐', status: 'active', bucket: 'active',
            startsAt: 0, expiresAt: null, activationDeadline: Date.now() + 86400000,
            activationStatus: activated ? 'activated' : 'pending', nodeCount: activated ? 1 : 0 }],
        } })
      case '/api/me/distribution':
        return route.fulfill({ json: [{
          instanceId: 'instance', planName: '待激活套餐', status: 'active', regions: ['sg', 'jp'],
          region: activated ? 'jp' : null,
        }] })
      case '/api/me/plans/instance/activate':
        expect(route.request().method()).toBe('POST')
        expect(route.request().postDataJSON()).toMatchObject({ regionPreference: 'jp', idempotencyKey: expect.any(String) })
        activated = true
        return route.fulfill({ json: { ok: true } })
      default: return route.fulfill({ status: 404, json: {} })
    }
  })
  await page.goto('/me/plans')
  const card = page.getByRole('article', { name: '待激活套餐' })
  await expect(card.getByRole('button', { name: '复制订阅链接' })).toBeDisabled()
  await card.getByRole('button', { name: '更多操作' }).click()
  await card.getByRole('button', { name: '激活套餐' }).click()
  const dialog = page.getByRole('dialog', { name: '激活套餐' })
  await dialog.getByRole('combobox', { name: '地区' }).click()
  await dialog.getByRole('option', { name: '日本' }).click()
  await dialog.getByRole('button', { name: '激活套餐' }).click()
  await expect(dialog).toBeHidden()
  await expect(card).toContainText('日本')
  await expect(card.getByRole('button', { name: '复制订阅链接' })).toBeEnabled()
  await expect(page).toHaveURL('/me/plans')
})
