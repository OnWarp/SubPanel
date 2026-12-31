import { expect, test, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const mainLinks = ['运营概览', '套餐管理', '用户管理', '上游供应', '系统设置']
const sectionLinks = ['节点目录', '运营管理', '操作与审计记录']
const sidebarLinks = ['运营概览', '套餐管理', '用户管理', '上游供应', ...sectionLinks, '系统设置']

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
    const sections = page.getByRole('navigation', { name: '管理板块' })
    await expect(sections.getByRole('link').locator('span:not(.nav-count)')).toHaveText(sectionLinks)
    await sections.getByRole('link', { name: '运营管理' }).click()
    await page.getByRole('navigation', { name: '运营管理导航' }).getByRole('link', { name: '订阅分发' }).click()
    await expect(sections.locator('a[aria-current="location"]')).toHaveText('运营管理')
    await page.locator('.admin-desktop-topbar').getByRole('link', { name: '运营概览' }).click()

    await page.setViewportSize({ width, height: 390 })
    const trigger = page.getByRole('button', { name: '打开导航' })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: '管理导航' })
    const drawer = dialog.getByRole('navigation', { name: '主导航' })
    await expect(drawer.getByRole('link').locator('span:not(.nav-count)')).toHaveText(sidebarLinks)
    expect(await dialog.boundingBox()).toMatchObject({ x: 0, y: 0, height: 390 })

    const account = dialog.getByLabel('admin，管理员账号菜单', { exact: true })
    const menu = page.getByRole('navigation', { name: '管理员账号菜单' })
    await expect(account).toBeInViewport({ ratio: 1 })
    await account.click()
    await expect(menu.getByRole('link', { name: '个人中心' })).toBeVisible()
    await expect(menu.getByRole('group', { name: '主题' })).toBeVisible()
    await expect(menu.getByRole('button', { name: '退出登录' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(account).toBeFocused()
    await drawer.getByRole('link', { name: '系统设置' }).click()
    await expect(page).toHaveURL('/admin/settings/registration')
    await expect(trigger).toBeFocused()
    await trigger.click()
    await expect(drawer.getByRole('link', { name: '系统设置' })).toHaveAttribute('aria-current', 'location')
    await expect(account).toBeInViewport({ ratio: 1 })
    await page.goBack()
    await trigger.click()
    await expect(drawer.getByRole('link', { name: '运营概览' })).toHaveAttribute('aria-current', 'page')
    await page.mouse.click(width - 5, 100)
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
    await expect(page.locator('.nav-dock')).toHaveCount(0)

    await page.setViewportSize({ width: 768, height: 844 })
    await expect(page.locator('.admin-drawer')).toHaveCount(0)
    await expect(page.locator('.admin-desktop-topbar').getByRole('link').locator('span:not(.nav-count)')).toHaveText(mainLinks)
  })
}

test('checks primary entries and active tabs at four viewport widths', async ({ page, baseURL }) => {
  await loginAdmin(page, baseURL!)
  for (const size of [{ width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1280, height: 900 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(size)
    await page.goto('/system/registration?keep=1')
    await expect(page).toHaveURL('/admin/settings/registration?keep=1')
    await expect(page.getByRole('heading', { name: '系统设置', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(size.width)

    const mobile = size.width < 768
    if (mobile) await page.getByRole('button', { name: '打开导航' }).click()
    const nav = page.getByRole('navigation', { name: '主导航', exact: true })
    await expect(nav.getByRole('link').locator('span:not(.nav-count)')).toHaveText(sidebarLinks)
    if (!mobile) await expect(nav.getByRole('link', { name: '操作与审计记录', exact: true })).toBeInViewport({ ratio: 1 })
    await expect(nav.getByRole('link', { name: '系统设置' })).toHaveAttribute('aria-current', 'location')
    await nav.getByRole('link', { name: '操作与审计记录', exact: true }).click()
    const tabs = page.getByRole('navigation', { name: '操作与审计记录导航' })
    await tabs.getByRole('link', { name: '审计日志' }).click()
    await expect(page).toHaveURL('/admin/audit')
    await expect(page.getByRole('heading', { name: '审计日志' })).toBeVisible()
    await expect(tabs.locator('a[aria-current="page"]')).toHaveText('审计日志')
    if (mobile) await page.getByRole('button', { name: '打开导航' }).click()
    await expect(nav.getByRole('link', { name: '操作与审计记录', exact: true })).toHaveAttribute('aria-current', 'location')
  }
})

const tabSections = [
  { name: '用户管理导航', owner: '用户管理', tabs: [
    ['用户', '/admin/users'], ['邀请', '/admin/users/invites'], ['回收站', '/admin/users/recycle-bin'],
    ['工单', '/admin/tickets'], ['兑换码', '/admin/redeem-codes'],
  ] },
  { name: '运营管理导航', owner: '运营管理', tabs: [
    ['公告', '/admin/notices'], ['知识库', '/admin/knowledge'], ['客户端下载', '/admin/downloads'],
    ['订阅分发', '/admin/distribution'],
  ] },
  { name: '操作与审计记录导航', owner: '操作与审计记录', tabs: [
    ['操作记录', '/admin/activity'], ['审计日志', '/admin/audit'],
  ] },
] as const

for (const width of [390, 1280]) {
  test(`restores all section tabs from deep links at ${width}px`, async ({ page, baseURL }) => {
    test.setTimeout(120_000)
    await loginAdmin(page, baseURL!)
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    const header = page.locator('.workspace-topbar')
    for (const { name, owner, tabs } of tabSections) {
      const track = header.locator('.topbar-navigation-slot').getByRole('navigation', { name })
      for (const [label, path] of tabs) {
        await test.step(path, async () => {
          await page.goto(path)
          await expect(track.locator('a[aria-current="page"]')).toHaveText(label)
          await page.reload()
          await expect(page).toHaveURL(path)
          await expect(track.getByRole('link')).toHaveText(tabs.map(([text]) => text))
          for (const [text, href] of tabs) {
            await expect(track.getByRole('link', { name: text, exact: true })).toHaveAttribute('href', href)
          }
          const current = track.locator('a[aria-current="page"]')
          await expect(current).toHaveText(label)
          await expect(current).toBeInViewport({ ratio: 1 })
          if (width === 390) await page.getByRole('button', { name: '打开导航' }).click()
          const nav = page.getByRole('navigation', { name: '主导航', exact: true })
          const selected = nav.locator('a[aria-current="location"]')
          await expect(selected).toHaveAttribute('aria-label', owner)
          if (width === 390) await page.keyboard.press('Escape')
        })
      }
    }

    if (width === 390) {
      await page.goto('/admin/distribution')
      // Magnified tab text makes the track overflow at the supported 390px viewport.
      const magnifiedText = await page.addStyleTag({ content: '.workspace-topbar .section-tabs { --font-tab: 24px }' })
      const track = header.getByRole('navigation', { name: '运营管理导航' })
      await expect.poll(() => track.evaluate(el => el.scrollLeft)).toBeGreaterThan(0)
      await expect(track.locator('a[aria-current="page"]')).toBeInViewport({ ratio: 1 })
      await track.hover()
      await page.mouse.wheel(-500, 0)
      await expect.poll(() => track.evaluate(el => el.scrollLeft)).toBe(0)
      await magnifiedText.evaluate(style => style.remove())
    }

    const shots = process.env.SECTION_TABS_SHOTS
    if (!shots) return
    await mkdir(shots, { recursive: true })
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    for (const [file, path, title] of [
      ['users', '/admin/users', '用户管理'],
      ['content', '/admin/downloads', '运营管理'],
      ['records', '/admin/audit', '审计日志'],
      ['settings', '/admin/settings/registration', '系统设置'],
      ['upstream', '/admin/upstream', '上游供应'],
    ]) {
      await page.goto(path)
      await expect(header.getByRole('heading', { name: title, exact: true })).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      if (file === 'users') await expect(page.getByRole('row', { name: /admin/ }).first()).toBeVisible()
      if (file === 'content') await expect(page.getByText('正在加载客户端…', { exact: true })).toBeHidden()
      if (file === 'records') await expect(page.getByText('加载审计日志…', { exact: true })).toBeHidden()
      if (file === 'settings') await expect(page.getByRole('group', { name: '注册模式' })).toBeVisible()
      if (file === 'upstream') await expect(page.getByRole('status', { name: '加载账户' })).toBeHidden()
      await page.screenshot({ path: join(shots, `${width}-${file}.png`), animations: 'disabled' })
      if (file === 'users') {
        if (width === 390) await page.getByRole('button', { name: '打开导航' }).click()
        const navigation = width === 390 ? page : page.locator('.sidebar')
        await navigation.screenshot({ path: join(shots, `${width}-navigation.png`), animations: 'disabled' })
      }
    }
  })
}
