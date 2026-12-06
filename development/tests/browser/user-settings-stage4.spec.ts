import { expect, test, type Page } from '@playwright/test'

// Stage 4 wiring: the personal center section and the three site-wide public
// policies (redeem / app downloads / user notification mail) referenced by
// both the personal center and the home page.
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

async function post(page: Page, path: string, data: Record<string, unknown>) {
  const result = await page.evaluate(async ({ path, data }) => {
    const response = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
    return { status: response.status, body: await response.text() }
  }, { path, data })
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
      headers, data: { username, password: userPassword, email: `${username}@example.com`, inviteCode },
    })
    expect(registered.status()).toBe(201)
    var userId = (await registered.json()).user.id as string
  } finally {
    await regPage.close()
  }
  const source = await post(page, '/api/admin/catalog/sources', { type: 'manual', name: 'Stage4 source', content: nodeLine })
  const sourceId = source.source.id as string
  const group = await post(page, '/api/admin/catalog/groups', {
    name: 'Stage4 group', sourceIds: [sourceId], includedNodeIds: [], excludedNodeIds: [], nodeOrder: [],
  })
  const { plan } = await post(page, '/api/admin/plan-definitions', {
    name: 'Stage4 plan', durationSeconds: null, nodeGroupIds: [group.group.id],
  })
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
  test('refuses redemption while disabled without consuming the code, then resumes', async ({ page, browser, baseURL }) => {
    test.setTimeout(180_000)
    await signInAdmin(page, baseURL!)
    const headers = { origin: new URL(baseURL!).origin }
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

      // Site-wide closure: entries hide and requests are refused.
      await changeSettings(page, headers, { 'user_settings.redeem_allowed': false })
      await userPage.reload()
      await expect(userPage.getByRole('button', { name: '兑换套餐' })).toHaveCount(0)
      await userPage.goto('/subscriptions')
      await expect(userPage.getByRole('button', { name: '兑换套餐' })).toHaveCount(0)
      const blocked = await userPage.evaluate(async code => {
        const response = await fetch('/api/me/plans/redeem/preview', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
        })
        return { status: response.status, code: (await response.json()).error?.code }
      }, code)
      expect(blocked).toEqual({ status: 403, code: 'REDEEM_DISABLED' })

      // Re-allowing resumes the original validation: the code still works.
      await changeSettings(page, headers, { 'user_settings.redeem_allowed': true })
      await userPage.goto('/me/plans')
      await expect(userPage.getByRole('button', { name: '兑换套餐' })).toBeVisible()
      const resumed = await userPage.evaluate(async code => {
        const response = await fetch('/api/me/plans/redeem/preview', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
        })
        return response.status
      }, code)
      expect(resumed).toBe(200)
    } finally {
      await userPage.close()
    }
  })

  test('hides the personal center entries while the account area stays reachable', async ({ page, browser, baseURL }) => {
    test.setTimeout(180_000)
    await signInAdmin(page, baseURL!)
    const headers = { origin: new URL(baseURL!).origin }
    await provisionUser(page, browser, baseURL!, 'stage4-mine-user')

    const userPage = await openUserSession(browser, baseURL, 'stage4-mine-user')
    try {
      await userPage.goto('/me')
      await expect(userPage.getByRole('region', { name: '套餐概览' })).toBeVisible()
      await expect(directory(userPage).getByRole('link', { name: '下载' })).toBeVisible()
      await expect(settingsNav(userPage).getByRole('link', { name: '通知设置' })).toBeVisible()

      await changeSettings(page, headers, {
        'user_settings.mine.show_subscription_summary': false,
        'user_settings.mine.show_app_download_entry': false,
        'user_settings.mine.show_notification_prefs_entry': false,
        'user_settings.mine.show_redeem_entry': false,
      })
      await userPage.goto('/me')
      // Optional modules disappear, the account area and basic operations stay.
      await expect(userPage.getByRole('region', { name: '套餐概览' })).toHaveCount(0)
      await expect(directory(userPage).getByRole('link', { name: '下载' })).toHaveCount(0)
      await expect(settingsNav(userPage).getByRole('link', { name: '通知设置' })).toHaveCount(0)
      await expect(userPage.getByRole('region', { name: '账户信息' })).toBeVisible()
      await expect(settingsNav(userPage).getByRole('link', { name: '安全' })).toBeVisible()
      await expect(settingsNav(userPage).getByRole('link', { name: '显示设置' })).toBeVisible()
      // The stored overview data is untouched; the summary comes back on re-open.
      await changeSettings(page, headers, { 'user_settings.mine.show_subscription_summary': true })
      await userPage.goto('/me')
      await expect(userPage.getByRole('region', { name: '套餐概览' })).toBeVisible()

      await changeSettings(page, headers, {
        'user_settings.mine.show_app_download_entry': true,
        'user_settings.mine.show_notification_prefs_entry': true,
        'user_settings.mine.show_redeem_entry': true,
      })
    } finally {
      await userPage.close()
    }
  })

  test('hides every download entry and disables the user app list while downloads are off', async ({ page, browser, baseURL }) => {
    test.setTimeout(180_000)
    await signInAdmin(page, baseURL!)
    const headers = { origin: new URL(baseURL!).origin }
    await provisionUser(page, browser, baseURL!, 'stage4-download-user')

    const userPage = await openUserSession(browser, baseURL, 'stage4-download-user')
    try {
      await userPage.goto('/me')
      await expect(directory(userPage).getByRole('link', { name: '下载' })).toBeVisible()

      await changeSettings(page, headers, { show_app_downloads: false })
      await userPage.goto('/me')
      // The site switch hides the entry even with the mine-section switch on.
      await expect(directory(userPage).getByRole('link', { name: '下载' })).toHaveCount(0)
      const apps = await userPage.evaluate(async () => {
        const response = await fetch('/api/apps', { credentials: 'same-origin' })
        return (await response.json()) as { downloadsEnabled: boolean; apps: unknown[] }
      })
      expect(apps).toEqual({ downloadsEnabled: false, apps: [] })
      await userPage.goto('/apps')
      await expect(userPage.getByText('APP 下载暂未开放')).toBeVisible()

      await changeSettings(page, headers, { show_app_downloads: true })
      await userPage.goto('/me')
      await expect(directory(userPage).getByRole('link', { name: '下载' })).toBeVisible()
    } finally {
      await userPage.close()
    }
  })

  test('notification preferences follow the three-factor rule', async ({ page, browser, baseURL }) => {
    test.setTimeout(180_000)
    await signInAdmin(page, baseURL!)
    const headers = { origin: new URL(baseURL!).origin }
    await provisionUser(page, browser, baseURL!, 'stage4-mail-user')

    const userPage = await openUserSession(browser, baseURL, 'stage4-mail-user')
    try {
      // Master switch off by default: the page says so and lists nothing.
      await userPage.goto('/me/notifications')
      await expect(userPage.getByText('管理员未启用通知邮件')).toBeVisible()

      await changeSettings(page, headers, {
        'user_settings.user_mail_enabled': true,
        'user_settings.user_mail_items': ['user_plan.redeemed', 'user_plan.expiring'],
      })
      await userPage.goto('/me/notifications')
      const redeemed = userPage.getByRole('switch', { name: '兑换套餐', exact: true })
      const expiring = userPage.getByRole('switch', { name: '套餐即将到期', exact: true })
      await expect(userPage.getByText('管理员未启用通知邮件')).toHaveCount(0)
      // User page: both allowed items visible, default subscribed (switch on).
      await expect(redeemed).toBeChecked()
      await expect(expiring).toBeChecked()

      // The user opts out of one item.
      await expiring.click()
      await userPage.getByRole('button', { name: '保存更改' }).click()
      await expect(userPage.getByRole('status').filter({ hasText: '通知偏好已保存' })).toBeVisible()

      // The admin closes the item: hidden from the page, choice retained.
      await changeSettings(page, headers, { 'user_settings.user_mail_items': ['user_plan.redeemed'] })
      await userPage.goto('/me/notifications')
      await expect(userPage.getByText('套餐即将到期')).toHaveCount(0)
      await expect(redeemed).toBeChecked()

      // Re-allowing resurfaces the original opt-out.
      await changeSettings(page, headers, { 'user_settings.user_mail_items': ['user_plan.redeemed', 'user_plan.expiring'] })
      await userPage.goto('/me/notifications')
      await expect(expiring).not.toBeChecked()
      await expect(redeemed).toBeChecked()

      // Closing the master switch hides the whole section again.
      await changeSettings(page, headers, { 'user_settings.user_mail_enabled': false })
      await userPage.goto('/me/notifications')
      await expect(userPage.getByText('管理员未启用通知邮件')).toBeVisible()
    } finally {
      await userPage.close()
    }
  })

  test('saves the personal center section from the unified admin page', async ({ page, baseURL }) => {
    test.setTimeout(90_000)
    await signInAdmin(page, baseURL!)
    await page.goto('/system/user-settings')
    await expect(page.getByText(/当前版本/)).toBeVisible()
    const mineSection = page.locator('#user-settings-mine')
    await expect(mineSection.getByRole('heading', { name: '个人中心', level: 2 })).toBeVisible()
    // Each site-wide policy has exactly one edit control in this section.
    for (const key of ['user_settings.redeem_allowed', 'show_app_downloads', 'user_settings.user_mail_enabled']) {
      await expect(mineSection.locator(`[data-setting-key="${key}"]`)).toHaveCount(1)
    }
    await expect(mineSection.locator('[data-setting-key="user_settings.user_mail_items"]')
      .getByRole('checkbox')).toHaveCount(4)
    const redeemEntry = mineSection.locator('[data-setting-key="user_settings.mine.show_redeem_entry"]').getByRole('switch')
    await expect(redeemEntry).toBeChecked()
    await redeemEntry.click()
    await expect(page.getByText('已修改 1 项')).toBeVisible()
    await page.getByRole('button', { name: '保存更改' }).click()
    await expect(page.getByRole('status').filter({ hasText: '用户端设置已保存' })).toBeVisible()
    const saved = await readAdminSettings(page)
    expect(saved.fields['user_settings.mine.show_redeem_entry'].value).toBe(false)
    // Restore for the following suites.
    await changeSettings(page, { origin: new URL(baseURL!).origin }, { 'user_settings.mine.show_redeem_entry': true })
  })
})
