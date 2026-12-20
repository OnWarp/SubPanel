import { expect, test } from '@playwright/test'
import type { ClientAppLink } from '../../../shared/client-apps'

// Screenshots for the client app install links (Roye, 2026-12-20).
// Local sample data only: example.com install URLs, never a real link.
// Output directory comes from CLIENT_APPS_SHOT_DIR and stays outside the tree.
const shotDir = process.env.CLIENT_APPS_SHOT_DIR || 'screenshots/client-apps'

const sampleApps: ClientAppLink[] = [
  {
    id: 'cli_1',
    name: '示例客户端 iOS',
    platform: 'ios',
    url: 'itms-services://?action=download-manifest&url=https://example.com/example-app.plist',
    description: '在 iPhone 或 iPad 上直接安装',
    iconUrl: null,
    sortOrder: 0,
  },
  {
    id: 'cli_2',
    name: '示例客户端 Windows',
    platform: 'windows',
    url: 'https://example.com/example-app-setup.exe',
    description: 'Windows 10 及以上',
    iconUrl: null,
    sortOrder: 1,
  },
  {
    id: 'cli_3',
    name: '示例客户端 Android',
    platform: 'android',
    url: 'https://example.com/example-app.apk',
    description: 'Android 8 及以上',
    iconUrl: null,
    sortOrder: 2,
  },
]

const adminApps = sampleApps.map((app, index) => ({
  ...app,
  enabled: index !== 2,
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
}))

const user = {
  id: 'usr_2', username: '演示用户', email: 'demo@example.test', role: 'user', enabled: true,
}

const planSummary = {
  total: 1, active: 1, expired: 0, pending: 0, disabled: 0, accessStatus: 'active',
  validUntil: Date.UTC(2030, 0, 1), hasPermanentActivePlan: false,
  nextExpiryAt: Date.UTC(2030, 0, 1), expiringSoonCount: 0, lastExpiredAt: null,
}

async function stubShell(page: import('@playwright/test').Page, role: 'admin' | 'user', apps: unknown[]) {
  const account = role === 'admin' ? { ...user, id: 'usr_1', username: 'admin', role: 'admin' } : user
  await page.route('**/api/bootstrap', route => route.fulfill({ json: { initialized: true, user: account } }))
  await page.route('**/api/user/settings', route => route.fulfill({
    json: {
      revision: 1,
      subscriptions: { pageEnabled: true, showAggregate: true, showPerPlan: true },
      nodes: { pageEnabled: true, defaultView: 'all', allowViewSwitch: true },
      mine: {
        showSubscriptionSummary: true, showRedeemEntry: true, showAppDownloadEntry: true,
        showNotificationPrefsEntry: true, redeemAllowed: true, appDownloadsEnabled: false,
        userMailEnabled: false, userMailItems: [],
      },
    },
  }))
  await page.route('**/api/user/navigation', route => route.fulfill({ json: { items: ['home', 'subscriptions', 'nodes', 'me'] } }))
  await page.route('**/api/client-apps', route => route.fulfill({ json: { apps } }))
  await page.route('**/api/admin/client-apps', route => route.fulfill({ json: { apps } }))
  await page.route('**/api/kb', route => route.fulfill({ json: { categories: [] } }))
  await page.route('**/api/apps', route => route.fulfill({ json: { downloadsEnabled: false, apps: [] } }))
  await page.route('**/api/me/shared-plans', route => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/account/profile', route => route.fulfill({
    json: { user: account, emailBound: true, avatar: { url: null }, session: null },
  }))
  await page.route('**/api/me/overview', route => route.fulfill({
    json: { user: account, plans: planSummary, nodeCount: 1, serverTime: '2026-12-20T00:00:00.000Z' },
  }))
}

for (const [width, height, label] of [[1440, 900, 'desktop'], [390, 844, 'mobile']] as const) {
  test(`administrator client section at ${label}`, async ({ page }) => {
    test.setTimeout(60_000)
    await page.setViewportSize({ width, height })
    await stubShell(page, 'admin', adminApps)
    await page.goto('/system/client-apps')
    await expect(page.getByRole('heading', { name: '客户端安装' })).toBeVisible()
    await expect(page.getByText('示例客户端 iOS')).toBeVisible()
    await page.screenshot({ path: `${shotDir}/admin-client-apps-${label}.png`, fullPage: true })
  })

  test(`user download section at ${label}`, async ({ page }) => {
    test.setTimeout(60_000)
    await page.setViewportSize({ width, height })
    await stubShell(page, 'user', sampleApps)
    await page.goto('/me')
    await expect(page.getByRole('heading', { name: '客户端下载' })).toBeVisible()
    await expect(page.getByRole('link', { name: '安装' })).toHaveAttribute('href', sampleApps[0]!.url)
    await page.screenshot({ path: `${shotDir}/user-client-downloads-${label}.png`, fullPage: true })
  })
}
