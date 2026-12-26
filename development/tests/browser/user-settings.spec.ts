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

test('renders the five sections on desktop and phone', async ({ page, baseURL }) => {
  test.setTimeout(60_000)
  mkdirSync(shots, { recursive: true })
  await signIn(page, baseURL!)
  await page.setViewportSize({ width: 1440, height: 900 })
  await openSettings(page)
  for (const name of ['导航', '首页', '订阅', '节点', '个人中心']) {
    await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible()
  }
  await expect(page.getByRole('heading', { name: '公共功能', level: 3 })).toBeVisible()
  await expect(page.getByRole('navigation', { name: '用户端设置分区' })).toBeVisible()
  await expect(page.getByRole('combobox', { name: '分区' })).toBeHidden()
  const navigation = page.locator('#user-settings-navigation')
  const home = page.locator('#user-settings-home')
  await expect(navigation.getByRole('navigation', { name: '底栏预览' }).locator('.dock-item')).toHaveText(['首页', '订阅', '节点', '我的'])
  await expect(navigation.getByRole('button', { name: '添加工单' })).toBeVisible()
  await expect(navigation.getByRole('button', { name: '移除节点' })).toBeVisible()
  await expect(home.getByRole('heading', { name: '当前快捷入口' })).toBeVisible()
  await expect(home.getByRole('button', { name: '添加外部链接' })).toBeVisible()
  await expect(page.getByText('第 2 阶段接线')).toHaveCount(0)
  await expect(page.getByRole('link', { name: '在旧页编辑底栏' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: '在旧页编辑快捷入口' })).toHaveCount(0)
  await expect(page.locator('[data-setting-key="user_settings.subscriptions.page_enabled"]').getByRole('switch')).toBeChecked()
  await expect(page.locator('[data-setting-key="user_settings.user_mail_enabled"]').getByRole('switch')).not.toBeChecked()
  await expect(page.getByText('Mihomo')).toBeVisible()
  await page.screenshot({ path: join(shots, 'desktop-1440.png'), fullPage: true })

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('navigation', { name: '用户端设置分区' })).toBeHidden()
  const picker = page.getByRole('combobox', { name: '分区' })
  await expect(picker).toBeVisible()
  await picker.click()
  await page.getByRole('listbox', { name: '分区' }).getByRole('option', { name: '节点' }).click()
  await expect(page.getByRole('heading', { name: '节点', level: 2 })).toBeInViewport()
  await page.screenshot({ path: join(shots, 'mobile-390.png'), fullPage: true })
})

test('saves the whole page and keeps the value after reload', async ({ page, baseURL }) => {
  test.setTimeout(60_000)
  await signIn(page, baseURL!)
  await openSettings(page)
  const toggle = page.locator('[data-setting-key="user_settings.mine.show_notification_prefs_entry"]').getByRole('switch')
  const before = await toggle.isChecked()
  await toggle.click()
  await expect(page.getByText('已修改 1 项')).toBeVisible()
  await page.getByRole('button', { name: '保存更改' }).click()
  await expect(page.getByRole('status').filter({ hasText: '用户端设置已保存' })).toBeVisible()
  await page.reload()
  await expect(page.locator('#user-settings-mine').getByRole('heading', { name: '个人中心', exact: true })).toBeVisible()
  if (before) await expect(toggle).not.toBeChecked()
  else await expect(toggle).toBeChecked()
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
  await page.getByRole('navigation', { name: '用户端设置分区' }).getByRole('link', { name: '导航' }).click()
  await expect(page.getByRole('heading', { name: '导航', level: 2 })).toBeInViewport()
  await expect(page.getByText('已修改 2 项')).toBeVisible()
  await page.getByRole('button', { name: '放弃更改' }).click()
  await expect(mailBefore ? mail : mail).toBeChecked({ checked: mailBefore })
  await expect(page.getByRole('button', { name: '保存更改' })).toHaveCount(0)
})

test('shows a revision conflict and reapplies the pending edit', async ({ page, baseURL }) => {
  test.setTimeout(60_000)
  await signIn(page, baseURL!)
  await openSettings(page)
  const headers = { origin: new URL(baseURL!).origin }
  const before = await (await page.request.get(adminPath)).json()
  const summaryKey = 'user_settings.mine.show_subscription_summary'
  const noticesKey = 'user_settings.mine.show_notification_prefs_entry'
  const notices = page.locator(`[data-setting-key="${noticesKey}"]`).getByRole('switch')
  const noticesBefore = await notices.isChecked()
  await notices.click()
  await expect(notices).toBeChecked({ checked: !noticesBefore })
  expect((await page.request.put(adminPath, {
    headers,
    data: { expectedRevision: before.revision, changes: { [summaryKey]: !before.fields[summaryKey].value } },
  })).status()).toBe(200)
  await page.getByRole('button', { name: '保存更改' }).click()
  const conflict = page.getByRole('region', { name: '版本冲突' })
  await expect(conflict).toBeVisible()
  await expect(conflict).toContainText('显示订阅摘要')
  await expect(notices).toBeChecked({ checked: !noticesBefore })
  await page.getByRole('button', { name: '刷新并重新应用' }).click()
  await expect(page.getByRole('status').filter({ hasText: '已载入最新版本，请确认修改后保存' })).toBeVisible()
  await expect(notices).toBeChecked({ checked: !noticesBefore })
  await page.getByRole('button', { name: '保存更改' }).click()
  await expect(page.getByRole('status').filter({ hasText: '用户端设置已保存' })).toBeVisible()
  const after = await (await page.request.get(adminPath)).json()
  expect(after.revision).toBe(before.revision + 2)
  expect(after.fields[summaryKey].value).toBe(!before.fields[summaryKey].value)
  expect(after.fields[noticesKey].value).toBe(!noticesBefore)
})

test('redirects the legacy entries to the unified sections', async ({ page, baseURL }) => {
  test.setTimeout(60_000)
  await signIn(page, baseURL!)
  await page.goto('/system/user-navigation')
  await expect(page).toHaveURL(/\/system\/user-settings#user-settings-navigation$/)
  await expect(page.locator('#user-settings-mine').getByRole('heading', { name: '个人中心', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: '导航', level: 2 })).toBeInViewport()
  await expect(page.locator('#user-settings-navigation').getByRole('navigation', { name: '底栏预览' })).toBeVisible()

  await page.goto('/system/home-shortcuts')
  await expect(page).toHaveURL(/\/system\/user-settings#user-settings-home$/)
  await expect(page.getByRole('heading', { name: '首页', level: 2 })).toBeInViewport()
  await expect(page.locator('#user-settings-home').getByRole('button', { name: '添加外部链接' })).toBeVisible()
})

test('saves the dock editor and restores defaults from the unified page', async ({ page, baseURL }) => {
  test.setTimeout(60_000)
  await signIn(page, baseURL!)
  const headers = { origin: new URL(baseURL!).origin }
  const navigationApi = '/api/admin/system/user-navigation'
  const defaults = ['home', 'subscriptions', 'nodes', 'me']
  const read = async () => (await page.request.get(navigationApi)).json() as Promise<{ revision: number; items: string[] }>
  let current = await read()
  if (JSON.stringify(current.items) !== JSON.stringify(defaults)) {
    expect((await page.request.put(navigationApi, { headers, data: { expectedRevision: current.revision, items: defaults } })).ok()).toBe(true)
    current = await read()
  }
  await openSettings(page)
  const editor = page.locator('#user-settings-navigation')
  const save = editor.getByRole('button', { name: '保存', exact: true })
  await expect(save).toBeDisabled()
  await editor.getByRole('button', { name: '移除节点' }).click()
  await save.click()
  await expect(page.getByRole('status').filter({ hasText: '用户移动端底栏已保存' })).toBeVisible()
  expect((await read()).items).toEqual(['home', 'subscriptions', 'me'])
  await editor.getByRole('button', { name: '恢复默认' }).click()
  await save.click()
  await expect(page.getByRole('status').filter({ hasText: '用户移动端底栏已保存' })).toBeVisible()
  expect((await read()).items).toEqual(defaults)
})

test('keeps the home shortcut into nodes when the dock hides the nodes entry', async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000)
  await signIn(page, baseURL!)
  const headers = { origin: new URL(baseURL!).origin }
  const navigationApi = '/api/admin/system/user-navigation'
  const shortcutsApi = '/api/admin/system/home-shortcuts'
  const navBefore = await (await page.request.get(navigationApi)).json() as { revision: number; items: string[] }
  const shortcutsBefore = await (await page.request.get(shortcutsApi)).json() as { revision: number; items: unknown[] }
  const nodesOnly = [{ id: 'nodes', type: 'internal', enabled: true, target: 'nodes' }]
  expect((await page.request.put(navigationApi, {
    headers, data: { expectedRevision: navBefore.revision, items: ['home', 'subscriptions', 'me'] },
  })).ok()).toBe(true)
  expect((await page.request.put(shortcutsApi, {
    headers, data: { expectedRevision: shortcutsBefore.revision, items: nodesOnly },
  })).ok()).toBe(true)

  expect((await page.request.put('/api/admin/system/registration', { headers, data: { mode: 'invite' } })).ok()).toBe(true)
  const invitations = await page.request.post('/api/admin/invitations', { headers, data: { type: 'batch', count: 1 } })
  expect(invitations.ok()).toBe(true)
  const inviteCode = (await invitations.json()).invitations[0].code as string
  const username = `stage2-nodes-${Date.now().toString(36)}`
  const userPassword = 'stage2 nodes user password'

  const userPage = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } })
  try {
    // Register through the user's own context: the response signs the new
    // user in, and the admin page must keep its own session.
    expect((await userPage.request.post('/api/register', {
      headers, data: { username, password: userPassword, email: `${username}@example.com`, inviteCode },
    })).status()).toBe(201)
    await userPage.context().clearCookies()
    await login(userPage, username, userPassword)
    await expect(userPage).toHaveURL(/\/home$/)
    const dock = userPage.getByRole('navigation', { name: '快捷导航', exact: true })
    await expect(dock.getByRole('link')).toHaveText(['首页', '订阅', '我的'])
    // The dock hides the nodes entry, but the home shortcut still enters the nodes page.
    const shortcutsSection = userPage.getByRole('region', { name: '快捷入口' })
    await expect(shortcutsSection).toBeVisible()
    await userPage.getByRole('link', { name: '节点', exact: true }).click()
    await expect(userPage).toHaveURL(/\/nodes$/)

    const disabled = [{ id: 'nodes', type: 'internal', enabled: false, target: 'nodes' }]
    const shortcutsNow = await (await page.request.get(shortcutsApi)).json() as { revision: number }
    expect((await page.request.put(shortcutsApi, {
      headers, data: { expectedRevision: shortcutsNow.revision, items: disabled },
    })).ok()).toBe(true)
    await userPage.goto('/home')
    // 移动端首页顶栏显示品牌，标题「首页」不再出现在顶栏。
    await expect(userPage.locator('.site-mobile-brand')).toBeVisible()
    await expect(userPage.getByRole('heading', { name: '首页', level: 1 })).toBeHidden()
    // No visible shortcut collapses the whole section.
    await expect(userPage.getByRole('region', { name: '快捷入口' })).toHaveCount(0)
  } finally {
    await userPage.close()
    const navNow = await (await page.request.get(navigationApi)).json() as { revision: number }
    await page.request.put(navigationApi, { headers, data: { expectedRevision: navNow.revision, items: navBefore.items } })
    const shortcutsNow = await (await page.request.get(shortcutsApi)).json() as { revision: number }
    await page.request.put(shortcutsApi, { headers, data: { expectedRevision: shortcutsNow.revision, items: shortcutsBefore.items } })
  }
})
