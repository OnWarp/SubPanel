import { expect, test, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const mainLinks = ['概览', '套餐', '用户', '上游', '设置']
const groups = {
  管理: mainLinks,
  用户管理: ['邀请', '回收站', '工单', '兑换码'],
  节点: ['节点目录'],
  内容与分发: ['公告', '知识库', '客户端下载', '订阅分发'],
  记录与通知: ['通知中心', '操作记录', '审计日志'],
}

async function loginAdmin(page: Page, origin: string) {
  const password = 'correct horse battery staple'
  const headers = { origin }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const bootstrap = await (await page.request.get('/api/bootstrap')).json()
  if (!bootstrap.initialized) {
    const setup = await page.request.post('/api/setup', {
      headers, data: { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET },
    })
    expect(setup.ok()).toBe(true)
  }
  const login = await page.request.post('/api/login', { headers, data: { username: 'admin', password } })
  expect(login.ok()).toBe(true)
}

for (const width of [390, 767]) {
  test(`administrator mobile account menu at ${width}px`, async ({ page, baseURL }) => {
    await loginAdmin(page, baseURL!)
    await page.setViewportSize({ width: 1024, height: 844 })
    await page.goto('/dashboard')
    await expect(page).toHaveURL('/admin')
    await page.locator('.sidebar').getByLabel('admin，管理员账号菜单', { exact: true }).click()
    await page.getByRole('button', { name: '顶部导航', exact: true }).click()
    await expect(page.locator('.admin-desktop-topbar')).toBeVisible()
    await expect(page.getByRole('navigation', { name: '管理板块' })).toBeVisible()

    await page.setViewportSize({ width, height: 390 })
    const trigger = page.getByRole('button', { name: '打开导航' })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: '管理导航' })
    const drawer = dialog.getByRole('navigation', { name: '主导航' })
    for (const [group, labels] of Object.entries(groups)) {
      await expect(drawer.getByRole('group', { name: group, exact: true }).getByRole('link')).toHaveText(labels)
    }
    expect(await dialog.boundingBox()).toMatchObject({ x: 0, y: 0, height: 390 })

    const account = dialog.getByLabel('admin，管理员账号菜单', { exact: true })
    const menu = page.getByRole('navigation', { name: '管理员账号菜单' })
    await expect(account).toBeInViewport({ ratio: 1 })
    await account.click()
    await expect(menu.getByRole('link', { name: '账户安全' })).toBeVisible()
    await expect(menu.getByRole('group', { name: '主题' })).toBeVisible()
    await expect(menu.getByRole('button', { name: '退出登录' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(account).toBeFocused()
    await drawer.getByRole('link', { name: '设置' }).click()
    await expect(page).toHaveURL('/admin/settings/registration')
    await expect(trigger).toBeFocused()
    await trigger.click()
    await expect(drawer.getByRole('link', { name: '设置' })).toHaveAttribute('aria-current', 'location')
    await expect(account).toBeInViewport({ ratio: 1 })
    await page.goBack()
    await trigger.click()
    await expect(drawer.getByRole('link', { name: '概览' })).toHaveAttribute('aria-current', 'page')
    await page.mouse.click(width - 5, 100)
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
    await expect(page.locator('.nav-dock')).toHaveCount(0)

    await page.setViewportSize({ width: 768, height: 844 })
    await expect(page.locator('.admin-drawer')).toHaveCount(0)
    await expect(page.locator('.admin-desktop-topbar').getByRole('link')).toHaveText(mainLinks)
  })
}

test('checks sidebar groups and active links at four viewport widths', async ({ page, baseURL }) => {
  await loginAdmin(page, baseURL!)
  const shots = process.env.URL_SIDEBAR_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  for (const size of [{ width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1280, height: 900 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(size)
    await page.goto('/system/registration?keep=1')
    await expect(page).toHaveURL('/admin/settings/registration?keep=1')
    await expect(page.getByRole('heading', { name: '注册设置', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(size.width)
    if (shots) await page.screenshot({ path: join(shots, `${size.width}-settings.png`), animations: 'disabled' })

    const mobile = size.width < 768
    if (mobile) await page.getByRole('button', { name: '打开导航' }).click()
    const nav = page.getByRole('navigation', { name: '主导航', exact: true })
    for (const [group, labels] of Object.entries(groups)) {
      await expect(nav.getByRole('group', { name: group, exact: true }).getByRole('link')).toHaveText(labels)
    }
    if (!mobile) await expect(nav.getByRole('link', { name: '审计日志' })).toBeInViewport({ ratio: 1 })
    await expect(nav.getByRole('link', { name: '设置' })).toHaveAttribute('aria-current', 'location')
    if (shots && mobile) await page.screenshot({ path: join(shots, '390-drawer-open.png'), animations: 'disabled' })
    await nav.getByRole('link', { name: '审计日志' }).click()
    await expect(page).toHaveURL('/admin/audit')
    await expect(page.getByRole('heading', { name: '审计日志' })).toBeVisible()
    if (mobile) await page.getByRole('button', { name: '打开导航' }).click()
    await expect(nav.getByRole('link', { name: '审计日志' })).toHaveAttribute('aria-current', 'page')
    if (shots && mobile) await page.screenshot({ path: join(shots, '390-drawer-audit.png'), animations: 'disabled' })
  }
})
