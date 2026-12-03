import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'

const adminPath = '/api/admin/system/user-settings'
const password = 'correct horse battery staple'
const shots = join(process.cwd(), 'development', 'screenshots', 'user-settings')

async function signIn(page: Page, baseURL: string) {
  const headers = { origin: new URL(baseURL).origin }
  if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
    expect((await page.request.post('/api/setup', {
      headers, data: { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET },
    })).status()).toBe(201)
  }
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/dashboard$/)
}

async function openSettings(page: Page) {
  await page.goto('/system/user-settings')
  await expect(page.getByText(/当前版本/)).toBeVisible()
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
  await expect(page.locator('[data-setting-key="user_mobile_navigation"] li')).toHaveText(['首页', '订阅', '节点', '我的'])
  await expect(page.locator('[data-setting-key="home_shortcuts"]')).toContainText('节点')
  await expect(page.locator('[data-setting-key="home_shortcuts"]')).toContainText('下载')
  await expect(page.getByText('第 2 阶段接线')).toHaveCount(2)
  await expect(page.getByRole('link', { name: '在旧页编辑底栏' })).toHaveAttribute('href', '/system/user-navigation')
  await expect(page.getByRole('link', { name: '在旧页编辑快捷入口' })).toHaveAttribute('href', '/system/home-shortcuts')
  await expect(page.locator('[data-setting-key="user_settings.subscriptions.page_enabled"]').getByRole('switch')).toBeChecked()
  await expect(page.locator('[data-setting-key="user_settings.user_mail_enabled"]').getByRole('switch')).not.toBeChecked()
  await expect(page.getByText('Mihomo')).toBeVisible()
  await page.screenshot({ path: join(shots, 'desktop-1440.png'), fullPage: true })

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('navigation', { name: '用户端设置分区' })).toBeHidden()
  const picker = page.getByRole('combobox', { name: '分区' })
  await expect(picker).toBeVisible()
  await picker.click()
  await page.getByRole('option', { name: '节点' }).click()
  await expect(page.getByRole('heading', { name: '节点', level: 2 })).toBeInViewport()
  await page.screenshot({ path: join(shots, 'mobile-390.png'), fullPage: true })
})

test('saves the whole page and keeps the value after reload', async ({ page, baseURL }) => {
  test.setTimeout(60_000)
  await signIn(page, baseURL!)
  await openSettings(page)
  const toggle = page.locator('[data-setting-key="user_settings.home.show_notices"]').getByRole('switch')
  const before = await toggle.isChecked()
  await toggle.click()
  await expect(page.getByText('已修改 1 项')).toBeVisible()
  await page.getByRole('button', { name: '保存更改' }).click()
  await expect(page.getByRole('status').filter({ hasText: '用户端设置已保存' })).toBeVisible()
  await page.reload()
  await expect(page.getByText(/当前版本/)).toBeVisible()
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
  const summaryKey = 'user_settings.home.show_subscription_summary'
  const noticesKey = 'user_settings.home.show_notices'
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
