// design-system-pr4.spec.ts — PR 4 acceptance: /me/:section migrated
// onto the SettingsPage template (the template's second real call; the first
// was the DEV-only example page). Covers both sections, the back link,
// the preserved 720px content wrapper, and 390/1440 x light/dark screenshots.
//
// Run from the repo root against an external vite dev server, as the other
// browser specs do (see development/playwright.config.ts):
//   SUBPANEL_EXTERNAL_SERVER=1 npx playwright test --config development/playwright.config.ts design-system-pr4
import { expect, test, type Page } from '@playwright/test'
import { DEFAULT_SITE_BRAND } from '../../../shared/site-brand'

const user = { id: 'pattern-user', username: 'pattern-user', role: 'user', enabled: true }
const profile = { user, avatar: { url: '' }, session: null }

const sections = [
  { path: 'security', heading: '安全' },
  { path: 'notifications', heading: '通知偏好' },
] as const

test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin
  const endpoints = new Map<string, object>([
    ['/api/bootstrap', { initialized: true, user }],
    ['/api/public/site', DEFAULT_SITE_BRAND],
    ['/api/account/profile', profile],
    ['/api/me/notifications/bindings', { items: [] }],
    ['/api/me/notifications/locale', { locale: 'zh-CN', options: ['zh-CN'] }],
    ['/api/me/notifications/preferences', { items: [] }],
    ['/api/me/notifications/inbox', { items: [], total: 0, unreadCount: 0 }],
    ['/api/user/navigation', { schemaVersion: 1, revision: 7, items: ['home', 'subscriptions', 'nodes', 'me'] }],
    // The shell checks download visibility on mount (useDownloadsEnabled).
    ['/api/apps', { downloadsEnabled: false, apps: [] }],
    // The shell fetches home notices on mount (home-notices.ts) and the
    // unified subscription for the expiry reminder (unified-subscription.ts).
    // Probe 2026-12-02: these are the only other GETs the sections issue.
    ['/api/notices', { notices: [] }],
    ['/api/user/subscription', { status: 'active', expiresAt: null, lastExpiredAt: null, permanent: true, subscriptionUrl: 'https://example.test/s/subscription-token', supportedFormats: ['mihomo'], importPlatforms: [], hasAvailableNodes: true, nodeCount: 1 }],
    // The user directory on /me checks knowledge access (user-navigation.ts).
    ['/api/kb', { categories: [] }],
    // Mine overview for the retired-section redirect target (/me).
    ['/api/me/overview', { user: { id: 'pattern-user', username: 'pattern-user', email: null, avatarUrl: '' }, plans: { total: 0, active: 0, expired: 0, pending: 0, disabled: 0, accessStatus: 'none', validUntil: null, hasPermanentActivePlan: false, nextExpiryAt: null, expiringSoonCount: 0, lastExpiredAt: null }, nodeCount: 0, serverTime: '2026-12-02T00:00:00.000Z' }],
  ])
  await page.route('**/*', async (route) => {
    const request = route.request()
    const { origin: requestOrigin, pathname } = new URL(request.url())
    if (requestOrigin === origin && !pathname.startsWith('/api/')) return route.continue()
    const fixture = requestOrigin === origin && request.method() === 'GET' && endpoints.get(pathname)
    if (!fixture) throw new Error(`Unexpected settings request: ${request.method()} ${request.url()}`)
    return route.fulfill({ json: fixture })
  })
})

async function openSection(page: Page, section: string) {
  await page.goto(`/me/${section}`)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  return page
}

async function expectNoOverflow(page: Page) {
  expect(await page.evaluate(() => ['html', '.workspace-content', '.content-page', '.upd-mine']
    .flatMap((selector) => [...document.querySelectorAll(selector)]
      .filter((element) => element.scrollWidth > element.clientWidth + 1)
      .map(() => selector)))).toEqual([])
}

for (const section of sections) {
  test(`${section.path}: heading, back link and section content render`, async ({ page }) => {
    await openSection(page, section.path)
    await expect(page.getByRole('heading', { name: section.heading, exact: true, level: 1 })).toBeVisible()
    const back = page.getByRole('link', { name: '个人中心' })
    await expect(back).toBeVisible()
    await expect(back).toHaveAttribute('href', '/me')
    // The 720px content wrapper survives the template migration.
    await expect(page.locator('.upd-mine')).toHaveCount(1)
    await expectNoOverflow(page)
  })
}

test('notifications: expiry reminder switch persists to localStorage', async ({ page }) => {
  await openSection(page, 'notifications')
  const toggle = page.getByRole('switch', { name: '到期提醒' })
  await expect(toggle).toBeVisible()
  await page.getByRole('button', { name: '到期前 7 天提醒', exact: true }).focus()
  await expect(page.getByRole('note', { name: '到期前 7 天提醒', exact: true })).toBeVisible()
  await toggle.click()
  await expect(toggle).toBeChecked()
  expect(await page.evaluate(() => localStorage.getItem('subpanel:expiry-reminder:pattern-user'))).toBe('1')
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  expect(await page.evaluate(() => localStorage.getItem('subpanel:expiry-reminder:pattern-user'))).toBe('0')
})

test('security: password section opens the change-password dialog', async ({ page }) => {
  await openSection(page, 'security')
  await expect(page.getByRole('heading', { name: '密码' })).toBeVisible()
  await page.getByRole('button', { name: '修改密码' }).click()
  await expect(page.getByLabel('当前密码')).toBeVisible()
  await expect(page.getByLabel('新密码', { exact: true })).toBeVisible()
  await expect(page.getByLabel('确认新密码')).toBeVisible()
  await expectNoOverflow(page)
})

test('display: mobile bar options render; retired support section redirects to Mine', async ({ page }) => {
  await openSection(page, 'display')
  await expect(page.locator('.upd-mine')).toBeVisible()
  await expectNoOverflow(page)

  await page.goto('/me/support')
  await expect(page).toHaveURL(/\/me$/)
  await expect(page.getByRole('link', { name: '帮助与支持', exact: true })).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: '常用功能' }).getByRole('link', { name: '公告', exact: true })).toBeVisible()
  await expectNoOverflow(page)
})

// Screenshots are review artifacts (not pixel snapshots): they are compared
// by the reviewer against the pre-migration captures, so font differences
// across machines cannot produce false failures.
for (const section of ['security', 'notifications'] as const) {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`screenshot ${section}-${viewport.width}-${theme}`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await page.emulateMedia({ colorScheme: theme })
        // Phase 6: the default theme is light; seed an explicit dark
        // preference so this test keeps asserting the dark rendering.
        if (theme === 'dark') {
          await page.addInitScript(() => {
            localStorage.setItem('subpanel.theme', 'dark')
            localStorage.setItem('subpanel:layout:guest:theme', 'dark')
          })
        }
        await openSection(page, section)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        await expectNoOverflow(page)
        const name = `me-${section}-${viewport.width}-${theme}.png`
        await page.locator('.content-page').screenshot({ path: `development/screenshots/design-system-pr4/${name}` })
      })
    }
  }
}
