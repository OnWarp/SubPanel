import { seedRegisterVerification } from './verification-fixture'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'

const adminPath = '/api/admin/system/user-settings'
const password = 'correct horse battery staple'
const shots = join(process.cwd(), 'development', 'screenshots', 'user-settings')

async function login(page: Page, username: string, secret: string) {
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill(username)
  await page.getByLabel('密码', { exact: true }).fill(secret)
  await page.getByRole('button', { name: '登录', exact: true }).click()
}

async function signIn(page: Page, baseURL: string) {
  const headers = { origin: new URL(baseURL).origin }
  if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
    expect((await page.request.post('/api/setup', {
      headers, data: { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET },
    })).status()).toBe(201)
  }
  await login(page, 'admin', password)
  await expect(page).toHaveURL(/\/dashboard$/)
}

async function openSettings(page: Page) {
  await page.goto('/system/user-settings')
  await expect(page.locator('#user-settings-mine').getByRole('heading', { name: '个人中心', exact: true })).toBeVisible()
}

test('renders the settings sections on desktop and phone', async ({ page, baseURL }) => {
  test.setTimeout(60_000)
  mkdirSync(shots, { recursive: true })
  await signIn(page, baseURL!)
  await page.setViewportSize({ width: 1440, height: 900 })
  await openSettings(page)
  for (const name of ['首页', '节点', '个人中心']) {
    await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible()
  }
  // The user dock is fixed to plans and nodes; there is no dock editor.
  await expect(page.locator('#user-settings-navigation')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '导航', level: 2 })).toHaveCount(0)
  const home = page.locator('#user-settings-home')
  await expect(home.getByRole('heading', { name: '当前快捷入口' })).toBeVisible()
  await expect(home.getByRole('button', { name: '添加外部链接' })).toBeVisible()
  await expect(page.getByText('第 2 阶段接线')).toHaveCount(0)
  await expect(page.getByRole('link', { name: '在旧页编辑底栏' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: '在旧页编辑快捷入口' })).toHaveCount(0)
  await expect(page.locator('[data-setting-key="user_settings.subscriptions.page_enabled"]')).toHaveCount(0)
  await expect(page.locator('[data-setting-key="user_settings.user_mail_enabled"]').getByRole('switch')).not.toBeChecked()
  await page.screenshot({ path: join(shots, 'desktop-1440.png'), fullPage: true })

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('#user-settings-nodes').getByRole('combobox', { name: '默认视图' })).toBeVisible()
  await page.screenshot({ path: join(shots, 'mobile-390.png'), fullPage: true })
})

test('saves the whole page and keeps the value after reload', async ({ page, baseURL }) => {
  test.setTimeout(60_000)
  await signIn(page, baseURL!)
  await openSettings(page)
  const toggle = page.locator('[data-setting-key="user_settings.user_mail_enabled"]').getByRole('switch')
  const before = await toggle.isChecked()
  await toggle.click()
  await expect(page.getByText('已修改 1 项')).toBeVisible()
  await page.getByRole('button', { name: '保存更改' }).click()
  await expect(page.getByRole('status').filter({ hasText: '用户端设置已保存' })).toBeVisible()
  await page.reload()
  await expect(page.locator('#user-settings-mine').getByRole('heading', { name: '个人中心', exact: true })).toBeVisible()
  if (before) await expect(toggle).not.toBeChecked()
  else await expect(toggle).toBeChecked()
  await toggle.click()
  await page.getByRole('button', { name: '保存更改' }).click()
  await expect(page.getByRole('status').filter({ hasText: '用户端设置已保存' })).toBeVisible()
})

test('discards unsaved edits across sections', async ({ page, baseURL }) => {
  test.setTimeout(60_000)
  await signIn(page, baseURL!)
  await openSettings(page)
  const mail = page.locator('[data-setting-key="user_settings.user_mail_enabled"]').getByRole('switch')
  const view = page.locator('[data-setting-key="user_settings.nodes.default_view"]').getByRole('combobox')
  const mailBefore = await mail.isChecked()
  await mail.click()
  await view.click()
  await page.getByRole('option', { name: '按订阅' }).click()
  await expect(page.getByText('已修改 2 项')).toBeVisible()
  await page.getByRole('heading', { name: '导航', level: 2 }).scrollIntoViewIfNeeded()
  await expect(page.getByRole('heading', { name: '导航', level: 2 })).toBeInViewport()
  await expect(page.getByText('已修改 2 项')).toBeVisible()
  await page.getByRole('button', { name: '放弃更改' }).click()
  await expect(mail).toBeChecked({ checked: mailBefore })
  await expect(page.getByRole('button', { name: '保存更改' })).toHaveCount(0)
})

test('shows a revision conflict and reapplies the pending edit', async ({ page, baseURL }) => {
  test.setTimeout(60_000)
  await signIn(page, baseURL!)
  await openSettings(page)
  const headers = { origin: new URL(baseURL!).origin }
  const before = await (await page.request.get(adminPath)).json()
  const viewKey = 'user_settings.nodes.default_view'
  const mailKey = 'user_settings.user_mail_enabled'
  const mail = page.locator(`[data-setting-key="${mailKey}"]`).getByRole('switch')
  const nextView = before.fields[viewKey].value === 'all' ? 'subscriptions' : 'all'
  const mailBefore = await mail.isChecked()
  await mail.click()
  await expect(mail).toBeChecked({ checked: !mailBefore })
  expect((await page.request.put(adminPath, {
    headers,
    data: { expectedRevision: before.revision, changes: { [viewKey]: nextView } },
  })).status()).toBe(200)
  await page.getByRole('button', { name: '保存更改' }).click()
  const conflict = page.getByRole('region', { name: '版本冲突' })
  await expect(conflict).toBeVisible()
  await expect(conflict).toContainText('默认视图')
  await expect(mail).toBeChecked({ checked: !mailBefore })
  await page.getByRole('button', { name: '刷新并重新应用' }).click()
  await expect(page.getByRole('status').filter({ hasText: '已载入最新版本，请确认修改后保存' })).toBeVisible()
  await expect(mail).toBeChecked({ checked: !mailBefore })
  await page.getByRole('button', { name: '保存更改' }).click()
  await expect(page.getByRole('status').filter({ hasText: '用户端设置已保存' })).toBeVisible()
  const after = await (await page.request.get(adminPath)).json()
  expect(after.revision).toBe(before.revision + 2)
  expect(after.fields[viewKey].value).toBe(nextView)
  expect(after.fields[mailKey].value).toBe(!mailBefore)
})

test('redirects the legacy entries to the unified sections', async ({ page, baseURL }) => {
  test.setTimeout(60_000)
  await signIn(page, baseURL!)
  await page.goto('/system/user-navigation')
  await expect(page).toHaveURL(/\/system\/user-settings$/)
  await expect(page.locator('#user-settings-mine').getByRole('heading', { name: '个人中心', exact: true })).toBeVisible()
  await expect(page.locator('#user-settings-navigation')).toHaveCount(0)

  await page.goto('/system/home-shortcuts')
  await expect(page).toHaveURL(/\/system\/user-settings#user-settings-home$/)
  await expect(page.getByRole('heading', { name: '首页', level: 2 })).toBeInViewport()
  await expect(page.locator('#user-settings-home').getByRole('button', { name: '添加外部链接' })).toBeVisible()
})

test('keeps the fixed two-entry user dock regardless of the legacy dock config', async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000)
  await signIn(page, baseURL!)
  const headers = { origin: new URL(baseURL!).origin }
  const navigationApi = '/api/admin/system/user-navigation'
  const navBefore = await (await page.request.get(navigationApi)).json() as { revision: number; items: string[] }
  expect((await page.request.put(navigationApi, {
    headers, data: { expectedRevision: navBefore.revision, items: ['tickets', 'subscriptions', 'me'] },
  })).ok()).toBe(true)
  await openSettings(page)
  await expect(page.locator('#user-settings-navigation')).toHaveCount(0)

  expect((await page.request.put('/api/admin/system/registration', { headers, data: { mode: 'invite' } })).ok()).toBe(true)
  const invitations = await page.request.post('/api/admin/invitations', { headers, data: { type: 'batch', count: 1 } })
  expect(invitations.ok()).toBe(true)
  const inviteCode = (await invitations.json()).invitations[0].code as string
  const username = `fixed-dock-${Date.now().toString(36)}`
  const userPassword = 'fixed dock user password'
  const userPage = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } })
  try {
    expect((await userPage.request.post('/api/register', {
      headers, data: { username, password: userPassword, email: `${username}@example.com`, code: await seedRegisterVerification(`${username}@example.com`), inviteCode },
    })).status()).toBe(201)
    await userPage.context().clearCookies()
    await login(userPage, username, userPassword)
    await expect(userPage).toHaveURL(/\/me\/plans$/)
    const dock = userPage.getByRole('navigation', { name: '快捷导航', exact: true })
    await expect(dock.getByRole('link')).toHaveText(['我的套餐', '节点'])
    await userPage.goto('/home')
    await expect(userPage).toHaveURL(/\/me\/plans$/)
    await dock.getByRole('link', { name: '节点' }).click()
    await expect(userPage).toHaveURL(/\/nodes$/)
  } finally {
    await userPage.close()
    const navNow = await (await page.request.get(navigationApi)).json() as { revision: number }
    await page.request.put(navigationApi, { headers, data: { expectedRevision: navNow.revision, items: navBefore.items } })
  }
})
