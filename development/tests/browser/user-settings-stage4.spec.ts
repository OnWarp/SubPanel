import { seedRegisterVerification } from './verification-fixture'
import { expect, test, type Page } from '@playwright/test'

// Personal center entries and external notification preferences.
const adminPath = '/api/admin/system/user-settings'
const adminPassword = 'correct horse battery staple'
const userPassword = 'stage4 user password 123'
const nodeLine = `ss://${btoa('aes-128-gcm:password')}@user.example.com:8388#Stage4Node`

async function login(page: Page, username: string, secret: string) {
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill(username)
  await page.getByLabel('密码', { exact: true }).fill(secret)
  await page.getByRole('button', { name: '登录', exact: true }).click()
}

async function signInAdmin(page: Page, baseURL: string) {
  const headers = { origin: new URL(baseURL).origin }
  if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
    expect((await page.request.post('/api/setup', {
      headers, data: { username: 'admin', password: adminPassword, setupSecret: process.env.BOOTSTRAP_SECRET },
    })).status()).toBe(201)
  }
  await login(page, 'admin', adminPassword)
  await expect(page).toHaveURL(/\/dashboard$/)
}

async function post(page: Page, path: string, data: Record<string, unknown>, method: 'POST' | 'PUT' = 'POST') {
  const result = await page.evaluate(async ({ method, path, data }) => {
    const response = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
    return { status: response.status, body: await response.text() }
  }, { method, path, data })
  expect(result.status, `${path} returned ${result.status} ${result.body}`).toBeLessThan(300)
  return result.body ? JSON.parse(result.body) : {}
}

type SettingsDocument = { revision: number; fields: Record<string, { value: unknown }> }

async function readAdminSettings(page: Page): Promise<SettingsDocument> {
  return (await page.request.get(adminPath)).json() as Promise<SettingsDocument>
}

async function changeSettings(page: Page, headers: Record<string, string>, changes: Record<string, unknown>) {
  const current = await readAdminSettings(page)
  const response = await page.request.put(adminPath, { headers, data: { expectedRevision: current.revision, changes } })
  expect(response.status(), JSON.stringify(await response.json())).toBe(200)
  return response.json() as Promise<SettingsDocument>
}

async function provisionUser(page: Page, browser: import('@playwright/test').Browser, baseURL: string, username: string) {
  const headers = { origin: new URL(baseURL).origin }
  await page.request.put('/api/admin/system/registration', { headers, data: { mode: 'invite' } })
  const invitations = await page.request.post('/api/admin/invitations', { headers, data: { type: 'batch', count: 1 } })
  const inviteCode = (await invitations.json()).invitations[0].code as string
  const regPage = await browser.newPage({ baseURL })
  try {
    const registered = await regPage.request.post('/api/register', {
      headers, data: { username, password: userPassword, email: `${username}@example.com`, code: await seedRegisterVerification(`${username}@example.com`), inviteCode },
    })
    expect(registered.status()).toBe(201)
    var userId = (await registered.json()).user.id as string
  } finally {
    await regPage.close()
  }
  await post(page, '/api/admin/catalog/sources', { type: 'manual', name: 'Stage4 source', content: nodeLine })
  const catalog = await page.evaluate(async () => (await fetch('/api/admin/catalog', { credentials: 'same-origin' })).json())
  const nodeId = catalog.nodes[0].id as string
  const { plan } = await post(page, '/api/admin/plan-definitions', {
    name: 'Stage4 plan', durationSeconds: null,
  })
  await post(page, `/api/admin/plan-definitions/${plan.id}/nodes`, { includedNodeIds: [nodeId] }, 'PUT')
  await post(page, `/api/admin/users/${userId}/plans`, { planId: plan.id, durationMode: 'permanent' })
  return { userId, planId: plan.id as string }
}

async function openUserSession(browser: import('@playwright/test').Browser, baseURL: string | undefined, username: string) {
  const userPage = await browser.newPage({ baseURL, viewport: { width: 1440, height: 900 } })
  await login(userPage, username, userPassword)
  await expect(userPage).toHaveURL(/\/home$/)
  return userPage
}

const directory = (page: Page) => page.getByRole('navigation', { name: '常用功能' })
const settingsNav = (page: Page) => page.getByRole('navigation', { name: '设置' })

test.describe.serial('stage 4 personal center and public policies', () => {
  test('opens redemption from both user pages and previews a valid code', async ({ page, browser, baseURL }) => {
    test.setTimeout(180_000)
    await signInAdmin(page, baseURL!)
    const { planId } = await provisionUser(page, browser, baseURL!, 'stage4-redeem-user')
    const generated = await post(page, '/api/admin/redeem-codes', {
      planId, quantity: 1, maxUses: 1, perUserLimit: 1, durationMode: 'snapshot',
    })
    const code = generated.codes[0].code as string

    const userPage = await openUserSession(browser, baseURL, 'stage4-redeem-user')
    try {
      // Default: the redeem entry is visible and the code previews cleanly.
      await userPage.goto('/me/plans')
      await expect(userPage.getByRole('button', { name: '兑换套餐' })).toBeVisible()
      const preview = await userPage.evaluate(async code => {
        const response = await fetch('/api/me/plans/redeem/preview', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
        })
        return { status: response.status, code: (await response.json()).error?.code }
      }, code)
      expect(preview).toEqual({ status: 200, code: undefined })

      await userPage.goto('/subscriptions')
      await expect(userPage.getByRole('button', { name: '兑换套餐' })).toBeVisible()
    } finally {
      await userPage.close()
    }
  })

  test('shows the personal center entries and account controls', async ({ page, browser, baseURL }) => {
    test.setTimeout(180_000)
    await signInAdmin(page, baseURL!)
    await provisionUser(page, browser, baseURL!, 'stage4-mine-user')

    const userPage = await openUserSession(browser, baseURL, 'stage4-mine-user')
    try {
      await userPage.goto('/me')
      await expect(userPage.getByRole('region', { name: '套餐概览' })).toBeVisible()
      await expect(directory(userPage).getByRole('link', { name: '下载' })).toBeVisible()
      await expect(settingsNav(userPage).getByRole('link', { name: '通知偏好' })).toBeVisible()

      await expect(userPage.getByRole('region', { name: '账户信息' })).toBeVisible()
      await expect(settingsNav(userPage).getByRole('link', { name: '安全' })).toBeVisible()
      await expect(settingsNav(userPage).getByRole('link', { name: '显示设置' })).toBeVisible()
    } finally {
      await userPage.close()
    }
  })

  test('keeps the downloads entry and app list available', async ({ page, browser, baseURL }) => {
    test.setTimeout(180_000)
    await signInAdmin(page, baseURL!)
    await provisionUser(page, browser, baseURL!, 'stage4-download-user')

    const userPage = await openUserSession(browser, baseURL, 'stage4-download-user')
    try {
      await userPage.goto('/me')
      await expect(directory(userPage).getByRole('link', { name: '下载' })).toBeVisible()

      const apps = await userPage.evaluate(async () => {
        const response = await fetch('/api/apps', { credentials: 'same-origin' })
        return (await response.json()) as { downloadsEnabled: boolean; apps: unknown[] }
      })
      expect(apps.downloadsEnabled).toBe(true)
      expect(apps.apps).toEqual(expect.any(Array))
      await directory(userPage).getByRole('link', { name: '下载' }).click()
      await expect(userPage.getByRole('heading', { name: '客户端下载' })).toBeVisible()
      await expect(userPage.getByText('APP 下载暂未开放')).toHaveCount(0)
    } finally {
      await userPage.close()
    }
  })

  test('notification preferences follow the unified policy matrix', async ({ page, browser, baseURL }) => {
    test.setTimeout(180_000)
    await signInAdmin(page, baseURL!)
    const headers = { origin: new URL(baseURL!).origin }
    await provisionUser(page, browser, baseURL!, 'stage4-mail-user')

    const userPage = await openUserSession(browser, baseURL, 'stage4-mail-user')
    try {
      // The unified matrix lists every administrator-allowed combo; optional
      // items start off by default (the user opts in themselves).
      await userPage.goto('/me/notifications')
      await expect(userPage.getByRole('heading', { name: '通知偏好' })).toBeVisible()
      await expect(userPage.getByRole('heading', { name: '渠道绑定状态' })).toBeVisible()
      await expect(userPage.getByRole('heading', { name: '站内通知' })).toBeVisible()
      await expect(userPage.getByRole('switch', { name: /· 站内/ })).toHaveCount(0)
      const expiringEmail = userPage.getByRole('switch', { name: '套餐即将到期 · 邮件' })
      await expect(expiringEmail).not.toBeChecked()

      // The user opts in to one combo; the change saves immediately.
      await expiringEmail.click()
      await expect(userPage.getByText('通知偏好已保存')).toBeVisible()
      await expect(expiringEmail).toBeChecked()

      // The administrator disables the combo: it disappears from the page.
      await page.request.fetch('/api/admin/notifications/policies', {
        headers: { ...headers, 'content-type': 'application/json' },
        method: 'PATCH', data: JSON.stringify({ eventId: 'user_plan.expiring', channelId: 'email', priority: 'disabled' }),
      })
      await userPage.goto('/me/notifications')
      await expect(expiringEmail).toHaveCount(0)

      // Re-allowing resurfaces the stored opt-in.
      await page.request.fetch('/api/admin/notifications/policies', {
        headers: { ...headers, 'content-type': 'application/json' },
        method: 'PATCH', data: JSON.stringify({ eventId: 'user_plan.expiring', channelId: 'email', priority: 'optional' }),
      })
      await userPage.goto('/me/notifications')
      await expect(expiringEmail).toBeChecked()
    } finally {
      await userPage.close()
    }
  })

  test('saves the personal center section from the unified admin page', async ({ page, baseURL }) => {
    test.setTimeout(90_000)
    await signInAdmin(page, baseURL!)
    await page.goto('/system/user-settings')
    await expect(page.locator('#user-settings-mine').getByRole('heading', { name: '个人中心', exact: true })).toBeVisible()
    const mineSection = page.locator('#user-settings-mine')
    await expect(mineSection.getByRole('heading', { name: '个人中心', level: 2 })).toBeVisible()
    for (const key of [
      'user_settings.redeem_allowed', 'show_app_downloads', 'user_settings.mine.show_subscription_summary',
      'user_settings.mine.show_redeem_entry', 'user_settings.mine.show_app_download_entry',
      'user_settings.mine.show_notification_prefs_entry',
    ]) {
      await expect(page.locator(`[data-setting-key="${key}"]`)).toHaveCount(0)
    }
    await expect(mineSection.locator('[data-setting-key="user_settings.user_mail_items"]')
      .getByRole('checkbox')).toHaveCount(4)
    const mailKey = 'user_settings.user_mail_enabled'
    const mail = mineSection.locator(`[data-setting-key="${mailKey}"]`).getByRole('switch')
    const initial = await mail.isChecked()
    await mail.click()
    await expect(page.getByText('已修改 1 项')).toBeVisible()
    await page.getByRole('button', { name: '保存更改' }).click()
    await expect(page.getByRole('status').filter({ hasText: '用户端设置已保存' })).toBeVisible()
    const saved = await readAdminSettings(page)
    expect(saved.fields[mailKey].value).toBe(!initial)
    // Restore for the following suites.
    await changeSettings(page, { origin: new URL(baseURL!).origin }, { [mailKey]: initial })
  })
})
