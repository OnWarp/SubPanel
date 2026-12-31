import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Page, type Locator } from '@playwright/test'

const externalURL = process.env.ADMIN_LIST_ACTIONS_BASE_URL
if (externalURL) test.use({ baseURL: externalURL })

const filters = '.sp-filter-bar'
const userActions = ['用户管理操作']
const pages: Array<{
  path: string
  destination?: string
  title: string
  tabs: string
  actions?: string[]
  filter?: string
}> = [
  { path: '/admin/users', title: '用户', tabs: '用户管理导航', actions: [...userActions, '发放套餐'], filter: filters },
  { path: '/admin/users/invites', title: '邀请', tabs: '用户管理导航', actions: ['创建邀请码'] },
  { path: '/admin/users/recycle-bin', title: '回收站', tabs: '用户管理导航', actions: userActions, filter: filters },
  { path: '/admin/plans', title: '套餐', tabs: '套餐管理导航', actions: ['新建'], filter: filters },
  { path: '/admin/redeem-codes', destination: '/admin/redeem-codes', title: '兑换码', tabs: '用户管理导航', actions: ['生成'], filter: filters },
  { path: '/admin/nodes', title: '节点', tabs: '', actions: ['添加节点'], filter: filters },
  { path: '/delivery/subscriptions', destination: '/admin', title: '运营概览', tabs: '' },
  { path: '/delivery/conversions', destination: '/admin', title: '运营概览', tabs: '' },
  { path: '/delivery/migration', destination: '/admin', title: '运营概览', tabs: '' },
  { path: '/admin/tickets', title: '工单', tabs: '用户管理导航', filter: filters },
  { path: '/admin/notices', title: '公告', tabs: '运营管理导航', actions: ['刷新', '新建公告'] },
  { path: '/admin/knowledge', title: '知识库', tabs: '运营管理导航', actions: ['新建'], filter: filters },
  { path: '/admin/downloads', title: '客户端下载', tabs: '运营管理导航', actions: ['查看用户端', '添加客户端'], filter: filters },
  { path: '/admin/activity', title: '操作记录', tabs: '操作与审计记录导航', actions: ['设置'], filter: '.activity-filters' },
  { path: '/admin/audit', title: '审计日志', tabs: '操作与审计记录导航', filter: filters },
  { path: '/admin/settings/registration', title: '注册设置', tabs: '系统设置导航' },
  { path: '/admin/settings/mail', title: '邮件设置', tabs: '系统设置导航' },
  { path: '/system/distribution', destination: '/admin/distribution', title: '订阅分发', tabs: '运营管理导航' },
  { path: '/system/status', destination: '/admin', title: '运营概览', tabs: '' },
  { path: '/system/user-navigation', destination: '/admin/settings/users', title: '用户端设置', tabs: '系统设置导航' },
  { path: '/system/home-shortcuts', destination: '/admin/settings/users#user-settings-home', title: '用户端设置', tabs: '系统设置导航' },
]

async function position(locator: Locator) {
  await expect(locator).toBeVisible({ timeout: 15_000 })
  const box = await locator.boundingBox()
  if (!box) throw new Error('Visible element has no bounding box')
  return box
}

async function loginAdmin(page: Page) {
  await page.goto('/login')
  const setup = page.getByRole('heading', { name: '初始化管理员' })
  const signIn = page.getByRole('button', { name: '登录', exact: true })
  await expect(setup.or(signIn)).toBeVisible()
  if (await setup.isVisible()) {
    await page.getByLabel('管理员用户名').fill('Admin')
    await page.getByLabel('管理员密码').fill('correct horse battery staple')
    await page.getByLabel('初始化密钥').fill(process.env.BOOTSTRAP_SECRET!)
    await page.getByRole('button', { name: '创建', exact: true }).click()
    await expect(page).toHaveURL(/\/login$/)
  }
  await page.getByLabel('用户名', { exact: true }).fill('admin')
  await page.getByLabel('密码', { exact: true }).fill('correct horse battery staple')
  await page.getByRole('button', { name: '登录' }).click()
  await expect(page).toHaveURL(/\/admin$/)
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`places subscription source controls below the tabs at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await loginAdmin(page)
    await page.goto('/catalog/sources')
    await expect(page).toHaveURL(/\/admin\/upstream\?view=sources$/)
    const section = page.getByRole('region', { name: '远程订阅' })
    const heading = await position(page.getByRole('group', { name: '上游标签页' }))
    const toolbar = section.getByRole('group', { name: '筛选' })
    const filter = await position(toolbar.getByRole('combobox', { name: '来源状态' }))
    const action = await position(toolbar.getByRole('button', { name: '添加来源' }))
    expect(filter.y).toBeGreaterThanOrEqual(heading.y + heading.height - 1)
    expect(action.y).toBeGreaterThanOrEqual(heading.y + heading.height - 1)
    expect(action.x).toBeGreaterThanOrEqual(0)
    expect(action.x + action.width).toBeLessThanOrEqual(viewport.width)
  })

  test(`orders admin list headers, actions and filters at ${viewport.width}px`, async ({ page, baseURL }, testInfo) => {
    test.setTimeout(180_000)
    await page.setViewportSize(viewport)
    await loginAdmin(page)
    const phase = process.env.ADMIN_LIST_ACTIONS_SCREENSHOTS
    const directory = join(process.cwd(), 'development', 'screenshots', 'admin-list-actions')
    if (phase === 'before' || phase === 'after') await mkdir(directory, { recursive: true })

    for (const entry of pages) {
      await test.step(entry.path, async () => {
        await page.goto(entry.path)
        await expect(page).toHaveURL(new URL(entry.destination ?? entry.path, baseURL).href)
        // 阶段②：旧入口跳到统一页的 hash 分区，文档加载完成后会自动滚到目标分区。
        // 等统一文档就绪（“个人中心”出现）、定位滚动落定，再回顶部量布局。
        const sectionHash = (entry.destination ?? '').split('#')[1]
        if (sectionHash) {
          await expect(page.locator('#user-settings-mine').getByRole('heading', { name: '个人中心', exact: true })).toBeVisible()
          await expect(page.locator(`#${sectionHash}`)).toBeInViewport()
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
          // The app scrolls an inner container, so reset every scrolled
          // ancestor of the target partition instead of the window only.
          await page.evaluate((id) => {
            let element = document.getElementById(id)
            while (element) {
              element = element.parentElement
              if (element && element.scrollTop > 0) element.scrollTop = 0
            }
            window.scrollTo(0, 0)
          }, sectionHash)
        }
        const title = await position(page.getByRole('heading', { name: entry.title, level: 1, exact: true }))
        if (!entry.tabs) return
        const merged = entry.tabs === '套餐管理导航'
        const nav = page.locator('.topbar-navigation-slot').getByRole('navigation', { name: entry.tabs, exact: true })
        if (merged) await expect(nav).toHaveCount(0)
        const tabs = merged ? title : await position(nav)
        const filter = entry.filter ? await position(page.locator(entry.filter)) : null
        const actions = []
        for (const name of entry.actions ?? []) {
          const workspace = page.locator('.workspace')
          const control = workspace.getByRole('button', { name, exact: true })
            .or(workspace.getByRole('link', { name, exact: true }))
          actions.push({
            name,
            box: await position(control),
            inHeader: await control.evaluate(element => Boolean(element.closest('.topbar-page-actions, .page-header-actions'))),
          })
        }

        const name = entry.path.slice(1).replaceAll('/', '-')
        await testInfo.attach(name, {
          contentType: 'application/json',
          body: JSON.stringify({ title, tabs, filter, actions }, null, 2),
        })
        if (phase === 'before' || phase === 'after') {
          await page.screenshot({ path: join(directory, `${name}-${viewport.width}-${phase}.png`), fullPage: true })
        }

        if (!merged && viewport.width >= 768) {
          // 页签是顶栏右端的页面选择器，与标题同行、位于标题右侧。
          expect.soft(tabs.y, `${entry.path} tabs share the title row`).toBeLessThan(title.y + title.height)
          expect.soft(tabs.x, `${entry.path} tabs to the right of the title`).toBeGreaterThanOrEqual(title.x + title.width - 1)
        } else if (!merged) {
          const drawer = await position(page.getByRole('button', { name: '打开导航' }))
          const center = (box: { y: number; height: number }) => box.y + box.height / 2
          expect.soft(Math.abs(center(tabs) - center(drawer)), `${entry.path} tabs share the drawer row`).toBeLessThanOrEqual(1)
          expect.soft(tabs.x, `${entry.path} tabs to the right of the drawer`).toBeGreaterThanOrEqual(drawer.x + drawer.width)
        }
        if (filter) expect.soft(tabs.y + tabs.height, `${entry.path} tabs above filters`).toBeLessThanOrEqual(filter.y + 1)
        const preserveInviteLayout = entry.path === '/admin/users/invites'
        const headerActions = ['/admin/knowledge', '/admin/activity'].includes(entry.path)
        for (const { name: label, box, inHeader } of actions) {
          const action = `${entry.path} ${label}`
          expect.soft(box.x, `${action} inside the viewport on the left`).toBeGreaterThanOrEqual(-1)
          expect.soft(box.x + box.width, `${action} inside the viewport on the right`).toBeLessThanOrEqual(viewport.width + 1)
          if (!headerActions && !preserveInviteLayout) {
            await expect(page.locator('.sp-filter-bar .content-toolbar-actions')
              .getByRole(label === '查看用户端' ? 'link' : 'button', { name: label, exact: true })).toBeVisible()
            expect.soft(inHeader, `${action} in its original content area`).toBe(false)
            expect.soft(box.y, `${action} below tabs`).toBeGreaterThanOrEqual(tabs.y + tabs.height - 1)
          } else if (preserveInviteLayout) {
            expect.soft(inHeader, `${action} in the invitation section`).toBe(false)
            expect.soft(box.y, `${action} below tabs`).toBeGreaterThanOrEqual(tabs.y + tabs.height - 1)
          } else if (viewport.width < 768) {
            expect.soft(inHeader, `${action} in its page header`).toBe(true)
            expect.soft(box.y, `${action} below the navigation row`).toBeGreaterThanOrEqual(tabs.y + tabs.height - 1)
          } else {
            expect.soft(box.y, `${action} below the title row`).toBeGreaterThanOrEqual(title.y - 10)
            expect.soft(box.x, `${action} to the right of the title`).toBeGreaterThanOrEqual(title.x + title.width - 1)
          }
        }
        if (preserveInviteLayout) {
          await expect(page.getByRole('region', { name: '注册邀请码' })
            .getByRole('button', { name: '创建邀请码', exact: true })).toBeVisible()
        }
      })
    }
  })
}
