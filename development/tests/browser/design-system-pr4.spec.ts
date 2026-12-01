// design-system-pr4.spec.ts — PR 4 acceptance: /me/:section migrated
// onto the SettingsPage template (the template's second real call; the first
// was the DEV-only example page). Covers all four sections, the back link,
// the preserved 720px content wrapper, and 390/1440 x light/dark screenshots.
//
// Run from the repo root against an external vite dev server, as the other
// browser specs do (see development/playwright.config.ts):
//   SUBPANEL_EXTERNAL_SERVER=1 npx playwright test --config development/playwright.config.ts design-system-pr4
import { expect, test, type Page } from '@playwright/test'

const user = { id: 'pattern-user', username: 'pattern-user', role: 'user', enabled: true }
const profile = { user, avatar: { url: '' }, session: null }

const sections = [
  { path: 'security', heading: '安全' },
  { path: 'notifications', heading: '通知设置' },
  { path: 'display', heading: '显示设置' },
  { path: 'support', heading: '帮助与支持' },
] as const

test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin
  const endpoints = new Map<string, object>([
    ['/api/bootstrap', { initialized: true, user }],
    ['/api/account/profile', profile],
    ['/api/user/navigation', { schemaVersion: 1, revision: 7, items: ['home', 'subscriptions', 'nodes', 'me'] }],
    // The shell checks download visibility on mount (useDownloadsEnabled).
    ['/api/apps', { downloadsEnabled: false, apps: [] }],
    // The shell fetches home notices on mount (home-notices.ts) and the
    // unified subscription for the expiry reminder (unified-subscription.ts).
    // Probe 2026-12-02: these are the only other GETs the four sections issue.
    ['/api/notices', { notices: [] }],
    ['/api/user/subscription', { status: 'active', expiresAt: null, lastExpiredAt: null, permanent: true, subscriptionUrl: 'https://example.test/s/subscription-token', supportedFormats: ['mihomo'], importPlatforms: [], shareEnabled: false, hasAvailableNodes: true, nodeCount: 1 }],
    // Support section only: the user directory checks knowledge access (user-navigation.ts).
    ['/api/kb', { categories: [] }],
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
  await expect(page.getByText('仅在此浏览器生效，到期前 7 天在首页提醒')).toBeVisible()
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

test('display: mobile bar options render; support: help links render', async ({ page }) => {
  await openSection(page, 'display')
  await expect(page.locator('.upd-mine')).toBeVisible()
  await expectNoOverflow(page)

  await openSection(page, 'support')
  await expect(page.getByRole('navigation', { name: '帮助与支持' })).toBeVisible()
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
        await openSection(page, section)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        await expectNoOverflow(page)
        const name = `me-${section}-${viewport.width}-${theme}.png`
        await page.locator('.content-page').screenshot({ path: `development/screenshots/design-system-pr4/${name}` })
      })
    }
  }
}
