import { expect, test, type Page } from '@playwright/test'

const admin = { id: 'settings-admin', username: 'admin', role: 'admin', enabled: true }

async function mockAdmin(page: Page) {
  await page.route('**/api/**', route => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname === '/api/bootstrap') return route.fulfill({ json: { initialized: true, user: admin } })
    if (pathname === '/api/account/profile') return route.fulfill({ json: { user: admin, avatar: { url: '' }, session: null } })
    if (pathname === '/api/admin/system/user-settings') {
      return route.fulfill({ json: { schemaVersion: 1, revision: 0, fields: {} } })
    }
    if (pathname === '/api/admin/system/home-shortcuts') {
      return route.fulfill({ json: { schemaVersion: 1, revision: 0, items: [], defaultItems: [], modules: { knowledge: true, downloads: false } } })
    }
    return route.fulfill({ status: 404, json: {} })
  })
}

test('starts a dashboard refresh from the keyboard and disables the pending action', async ({ page }) => {
  await mockAdmin(page)
  await page.route('**/api/admin/overview', route => route.fulfill({
    json: {
      availability: 'available',
      metrics: {},
      nodeRefresh: { data: { current: null, lastAttempt: null } },
      systemStatuses: [],
      attentionItems: { availability: 'available', sourceFailures: 0, expiringPlans: 0 },
    },
  }))
  const jobs = '/api/admin/catalog/refresh-jobs'
  let starts = 0
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const job = {
    id: 'controls-refresh', status: 'running', trigger: 'manual', completed: 0, total: 1,
  }
  await page.route('**' + jobs + '/' + job.id, route => route.fulfill({ json: { job } }))
  await page.route('**' + jobs, async route => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().postDataJSON().requestId).toMatch(/^[\da-f-]{36}$/u)
    starts++
    await held
    return route.fulfill({ status: 202, json: { job } })
  })

  await page.goto('/dashboard')
  await page.locator('.admin-overview-more > summary').click()
  const start = page.getByRole('button', { name: '立即拉取节点' })
  await expect(start).toBeEnabled()
  await page.keyboard.press('Tab')
  await start.focus()
  await expect(start).toBeFocused()
  await expect(start).toHaveCSS('outline-style', 'solid')
  try {
    await page.keyboard.press('Enter')
    const pending = page.getByRole('button', { name: '正在启动' })
    await expect(pending).toBeDisabled()
    await expect(pending).toHaveAttribute('aria-busy', 'true')
    await pending.evaluate(button => (button as HTMLButtonElement).click())
    await expect.poll(() => starts).toBe(1)
  } finally {
    release()
  }
  await expect(page.getByRole('progressbar', { name: '来源拉取进度' })).toBeVisible()
  await expect(start).toBeDisabled()
  expect(starts).toBe(1)
})
