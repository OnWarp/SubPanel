import { expect, test } from '@playwright/test'

test('shows supplier usage and the merged node list', async ({ page }) => {
  const user = { id: 'reader', username: 'reader', role: 'user', enabled: true, email: null }
  const plans = { total: 1, active: 1, pending: 0, expired: 0, disabled: 0, accessStatus: 'active' }
  await page.route('**/api/**', route => {
    switch (new URL(route.request().url()).pathname) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user } })
      case '/api/user/navigation':
        return route.fulfill({ json: { items: ['home', 'subscriptions', 'nodes', 'me'] } })
      case '/api/user/subscription/presentation':
        return route.fulfill({ json: { ownsInstances: true, importPlatforms: [] } })
      case '/api/me/subscriptions':
        return route.fulfill({ json: { plans, aggregate: { activeCount: 1, nodeCount: 2, domainConfigured: true, copyable: true },
          packages: [{ instanceId: 'instance', name: '混合套餐', status: 'active', nodeCount: 2, expiresAt: null,
            copyable: true, providerUsage: { usedBytes: 250, quotaBytes: 1000, capturedAt: Date.UTC(2026, 11, 1) } }] } })
      case '/api/user/subscription/node-browser':
        return route.fulfill({ json: { hasActiveSubscription: true, total: 2, matched: 2, nextCursor: null,
          nodes: [
            { id: 'node_1', name: '静态节点', protocol: 'shadowsocks', regionLabel: 'jp', subscriptions: [] },
            { id: 'provider:slot:node', name: '供应节点', protocol: 'shadowsocks', regionLabel: 'sg', subscriptions: [] },
          ], groups: [], protocols: ['shadowsocks'] } })
      default: return route.fulfill({ status: 404, json: {} })
    }
  })

  await page.goto('/subscriptions')
  const usage = page.getByRole('progressbar', { name: '供应流量用量' })
  await expect(usage).toHaveAttribute('value', '250')
  await expect(usage).toHaveAttribute('max', '1000')
  await page.goto('/nodes')
  await expect(page.getByText('静态节点', { exact: true })).toBeVisible()
  await expect(page.getByText('供应节点', { exact: true })).toBeVisible()
})
