import { expect, test, type Page } from '@playwright/test'
import { seedRegisterVerification } from './verification-fixture'

test.describe('Administrator frontend', () => {
  async function loginAdmin(page: Page) {
    await page.goto('/login')
    await page.getByLabel('用户名', { exact: true }).fill('admin')
    await page.getByLabel('密码', { exact: true }).fill('correct horse battery staple')
    await page.getByRole('button', { name: '登录' }).click()
  }

  const sidebar = (page: Page) => page.getByRole('navigation', { name: '主导航' })
  async function openSidebarPage(page: Page, name: string) {
    await sidebar(page).getByRole('link', { name, exact: true }).click()
  }

  const openSources = async (page: Page) => {
    await sidebar(page).getByRole('link', { name: '上游供应', exact: true }).click()
    await page.getByRole('group', { name: '上游标签页' }).getByRole('button', { name: '远程订阅' }).click()
  }

  test('opens the administrator dashboard and exposes the core navigation', async ({ page }) => {
    await page.goto('/')
    if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
      await expect(page.getByRole('heading', { name: '初始化管理员' })).toBeVisible()
      await page.getByLabel('管理员用户名').fill('Admin')
      await page.getByLabel('管理员密码').fill('correct horse battery staple')
      await page.getByLabel('初始化密钥').fill(process.env.BOOTSTRAP_SECRET!)
      await page.getByRole('button', { name: '创建', exact: true }).click()

      await expect(page).toHaveURL(/\/login$/)
    }
    await loginAdmin(page)

    await expect(page).toHaveURL(/\/admin$/)
    await expect(page.getByRole('heading', { name: '运营概览' })).toBeVisible()
    await expect(page.locator('.workspace-topbar').getByRole('heading', { name: '运营概览' })).toBeVisible()
    await expect(sidebar(page).getByRole('link').locator('span:not(.nav-count)')).toHaveText(['运营概览', '套餐管理', '用户管理', '上游供应', '节点目录', '运营管理', '审计记录', '系统设置'])
    await openSidebarPage(page, '节点目录')
    await expect(page).toHaveURL(/\/admin\/nodes$/)
    await expect(sidebar(page).getByRole('link', { name: '节点目录', exact: true })).toHaveAttribute('aria-current', 'page')
  })

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`fills the administrator workspace in ${colorScheme} theme`, async ({ page }) => {
      await page.emulateMedia({ colorScheme })
      await page.setViewportSize({ width: 1440, height: 900 })
      // Phase 6: the default theme is light; seed an explicit dark preference
      // so this test keeps asserting the dark rendering (the admin layout
      // JSON is seeded from subpanel.theme on first login).
      if (colorScheme === 'dark') {
        await page.addInitScript(() => {
          localStorage.setItem('subpanel.theme', 'dark')
          localStorage.setItem('subpanel:layout:guest:theme', 'dark')
        })
      }
      await loginAdmin(page)
      await expect(page).toHaveURL(/\/admin$/)
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)

      for (const layout of ['sidebar', 'topbar', 'mobile'] as const) {
        if (layout === 'topbar') {
          await page.locator('.sidebar .admin-account summary').click()
          await page.getByRole('button', { name: '顶部导航', exact: true }).click()
          await expect(page.locator('.admin-desktop-topbar')).toBeVisible()
        }
        if (layout === 'mobile') {
          await page.setViewportSize({ width: 390, height: 844 })
          await expect(page.getByRole('button', { name: '打开导航' })).toBeVisible()
        }

        for (const [path, heading] of [['/dashboard', '运营概览'], ['/catalog/nodes', '节点目录']]) {
          await test.step(`${layout} ${path}`, async () => {
            await page.goto(path, { waitUntil: 'domcontentloaded' })
            await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible({ timeout: 15_000 })
            const shell = page.locator('.app-layout.admin-layout')
            const workspace = shell.locator(':scope > .workspace')
            await expect(workspace).toHaveCSS('margin', '0px')
            // 桌面内嵌面板带软阴影，移动端全出血无阴影。
            if (layout === 'mobile') await expect(workspace).toHaveCSS('box-shadow', 'none')
            else await expect(workspace).not.toHaveCSS('box-shadow', 'none')
            const available = await shell.evaluate(element => {
              const style = getComputedStyle(element)
              const sidebar = element.querySelector(':scope > .sidebar')
              const topbar = element.querySelector(':scope > .admin-desktop-topbar')
              const x = sidebar && sidebar.getBoundingClientRect().width
                ? sidebar.getBoundingClientRect().right + Number.parseFloat(style.columnGap)
                : Number.parseFloat(style.paddingLeft)
              const y = topbar
                ? topbar.getBoundingClientRect().bottom + Number.parseFloat(style.rowGap)
                : Number.parseFloat(style.paddingTop)
              return {
                x, y,
                width: innerWidth - x - Number.parseFloat(style.paddingRight),
                height: innerHeight - y - Number.parseFloat(style.paddingBottom),
              }
            })
            expect(await workspace.boundingBox()).toEqual(available)
          })
        }
      }
    })
  }

  test('shows overview progress and the filtered links on desktop and mobile', async ({ page }) => {
    const job = {
      id: 'admin-refresh-smoke', status: 'running', trigger: 'manual', busy: 1,
      startedAt: '2026-11-30T10:00:00.000Z', total: 2, completed: 1, succeeded: 1, failed: 0, skipped: 0,
    }
    let requested = false
    await page.route('**/api/admin/overview', route => route.fulfill({ json: {
      availability: 'available',
      metrics: { enabledNodes: 1, enabledSources: 2, enabledUsers: 1, expiringPlans: 0 },
      nodeRefresh: { data: { current: null, lastCompleted: null, lastAttempt: null, lastAllSucceededAt: null } },
      systemStatuses: [{ id: 'notifications', state: 'disabled' }],
      attentionItems: { availability: 'available', sourceFailures: 1, expiringPlans: 2 },
      subscriptionAccess: { availability: 'no_data' },
    } }))
    await page.route('**/api/admin/distribution/overview', route => route.fulfill({ json: {
      onSalePlans: 3, activeInstances: 2, pools: { total: 4, fillRate: 0.5, freeSlots: 2 },
      balanceMinor: 1234, monthCostMinor: 0, monthRevenueMinor: null, exceptions: { low_balance: 1 },
    } }))
    await page.route('**/api/admin/distribution/exceptions', route => route.fulfill({ json: [{
      type: 'low_balance', severity: 'warning', title: '上游余额不足', detail: '余额低于阈值',
      target: { kind: 'account', id: 'test-account' }, actionLabel: '查看上游账户',
    }] }))
    await page.route('**/api/admin/catalog/refresh-jobs', route => {
      expect(route.request().method()).toBe('POST')
      expect(route.request().postDataJSON().requestId).toMatch(/^[\da-f-]{36}$/u)
      requested = true
      return route.fulfill({ status: 202, json: { job } })
    })
    let reads = 0
    await page.route(`**/api/admin/catalog/refresh-jobs/${job.id}`, route => {
      expect(route.request().method()).toBe('GET')
      reads += 1
      return route.fulfill({ json: { job: { ...job, busy: 0 } } })
    })
    await page.route(`**/api/admin/catalog/refresh-jobs/${job.id}/run`, () => {
      throw new Error('The dashboard must not advance refresh jobs')
    })
    await loginAdmin(page)
    const metrics = page.getByRole('navigation', { name: '资源概览' })
    await expect(metrics.getByRole('link')).toHaveText(['余额$12.34', '在售套餐3', '活跃用户1', '池填充率50%'])
    const exceptions = page.getByRole('region', { name: '待处理异常' })
    await expect(exceptions.getByText('上游余额不足')).toBeVisible()
    await expect(exceptions.getByText('2 个套餐将在 24 小时内到期')).toBeVisible()
    await expect(exceptions.getByRole('link', { name: '查看上游账户' })).toHaveAttribute('href', /\/admin\/upstream/)
    const more = page.getByRole('button', { name: '更多', exact: true })
    await expect(page.getByRole('button', { name: '立即拉取节点' })).toBeHidden()
    await more.click()
    await expect(page.getByText('尚未执行', { exact: true })).toBeVisible()
    await expect(page.getByRole('table', { name: '' }).getByText('未启用')).toBeVisible()
    await page.getByRole('button', { name: '立即拉取节点' }).click()
    await expect(page.locator('.sp-toast').getByRole('status')).toHaveText('拉取中 1/2')
    expect(requested).toBe(true)
    await expect.poll(() => reads).toBeGreaterThan(0)
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.locator('.sp-toast').getByRole('status')).toHaveText('拉取中 1/2')
    await page.keyboard.press('Escape')
    const metric = metrics.getByRole('link', { name: '活跃用户 1', exact: true })
    await expect(metric).toHaveAttribute('href', '/admin/users?status=enabled')
    await metric.click()
    await expect(page).toHaveURL(/\/admin\/users\?status=enabled$/)
    await page.goto('/dashboard')
    await page.getByRole('listitem').filter({ hasText: '1 个来源刷新失败' }).getByRole('link', { name: '查看' }).click()
    await expect(page).toHaveURL(/\/admin\/upstream\?status=error&view=sources$/)
    const sources = page.getByRole('region', { name: '远程订阅', exact: true })
    await expect(sources).toBeVisible()
    await expect(sources.getByRole('combobox', { name: '来源状态' })).toHaveText('需处理')
  })

  test('shows the latest source retry independently of the attempt history', async ({ page }) => {
    const id = 'admin-retry-smoke'
    const sourceId = 'src_1'
    const finishedAt = '2026-11-30T10:00:00.000Z'
    let retried = false
    await page.route('**/api/admin/overview', route => route.fulfill({ json: {
      availability: 'available',
      metrics: { enabledNodes: 0, enabledSources: 1, enabledUsers: 1, expiringPlans: 0 },
      nodeRefresh: { data: { current: null, lastCompleted: null, lastAllSucceededAt: null, lastAttempt: {
        id, status: 'failed', trigger: 'manual', startedAt: finishedAt, finishedAt,
        total: 1, completed: 1, succeeded: 0, failed: 1, skipped: 0,
      } } },
      systemStatuses: [],
      attentionItems: { sourceFailures: 1, expiringPlans: 0 },
    } }))
    await page.route(`**/api/admin/catalog/refresh-jobs/${id}/items`, route => route.fulfill({ json: {
      items: [{
        sourceId, name: '重试冒烟来源', outcome: 'failed', canRetry: !retried,
        latestRetry: retried ? { status: 'success', finishedAt } : null,
        retryState: null, errorCode: null, dataState: null, durationMs: null, added: null,
      }],
    } }))
    await page.route(new RegExp(`/sources/${sourceId}/refresh\\?refreshJobId=${id}$`), route => {
      expect(retried).toBe(false)
      expect(route.request().method()).toBe('POST')
      retried = true
      return route.fulfill({ json: { success: true } })
    })
    await page.route(`**/api/admin/catalog/refresh-jobs/${id}/attempts`, route => route.fulfill({
      json: { attempts: [], nextCursor: null },
    }))
    await loginAdmin(page)
    await page.getByRole('button', { name: '更多', exact: true }).click()
    await page.getByRole('button', { name: '来源结果', exact: true }).click()
    await page.getByRole('button', { name: '重试来源', exact: true }).click()
    await expect(page.getByText('重试成功', { exact: false })).toBeVisible()
    await expect(page.getByRole('button', { name: '重试来源', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: '查看尝试记录', exact: true }).click()
    await expect(page.getByText('暂无尝试记录', { exact: true })).toBeVisible()
    await expect(page.getByText('重试成功', { exact: false })).toBeVisible()
  })

  test('opens the operation log, filters events and shows desktop and phone details', async ({ page }) => {
    await loginAdmin(page)
    await expect(page).toHaveURL(/\/admin$/)
    await openSidebarPage(page, '审计记录')
    await page.getByRole('navigation', { name: '审计记录导航' }).getByRole('link', { name: '操作记录' }).click()
    await expect(page.getByRole('heading', { name: '审计记录', exact: true })).toBeVisible()
    const tabs = page.getByRole('navigation', { name: '操作记录分类' })
    await expect(tabs.getByRole('link')).toHaveText(['订阅拉取', '账号操作', '管理操作'])
    await expect(tabs.getByRole('link', { name: '订阅拉取' })).toHaveAttribute('aria-current', 'page')
    await tabs.getByRole('link', { name: '管理操作' }).click()
    await expect(tabs.getByRole('link', { name: '管理操作' })).toHaveAttribute('aria-current', 'page')
    const accountTab = tabs.getByRole('link', { name: '账号操作' })
    await accountTab.click()
    await expect(accountTab).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('row').filter({ hasText: '管理员登录' }).first()).toBeVisible()
    const userFilter = page.getByLabel('用户 ID', { exact: true })
    await userFilter.fill('usr_1')
    await expect(userFilter).toHaveValue('usr_1')
    await page.getByRole('button', { name: '筛选', exact: true }).click()
    await expect(page).toHaveURL(/userId=usr_1/)
    await page.getByRole('row').filter({ hasText: '管理员登录' }).first().getByRole('link').click()
    const drawer = page.getByRole('dialog', { name: '记录详情' })
    await expect(drawer).toBeVisible()
    await expect(drawer.getByText('追踪 ID', { exact: true })).toBeVisible()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole('heading', { name: '记录详情' })).toBeVisible()
    await expect(drawer).toHaveCount(0)
    await page.goto('/users/usr_1')
    await page.getByRole('link', { name: '操作记录', exact: true }).click()
    await expect(page).toHaveURL(/\/admin\/activity\?userId=usr_1$/)
    await expect(page.getByLabel('用户 ID', { exact: true })).toHaveValue('usr_1')
  })

  test('previews and saves a source, then keeps the edit drawer open on backdrop clicks', async ({ page }) => {
    await loginAdmin(page)
    await openSources(page)
    await expect(page).toHaveURL(/\/admin\/upstream\?view=sources$/)
    const card = page.getByRole('region', { name: '远程订阅', exact: true })
    await expect(page.getByRole('button', { name: '添加来源' })).toBeVisible()
    await expect(card.getByText('暂无来源')).toBeVisible()
    await expect(page.locator('.workspace-topbar').getByRole('button', { name: '退出登录' })).toHaveCount(0)
    await page.locator('.sidebar .admin-account summary').click()
    const accountMenu = page.getByRole('navigation', { name: '管理员账号菜单' })
    await expect(accountMenu.getByRole('button', { name: '退出登录' })).toBeVisible()
    await expect(page.locator('.workspace-topbar .theme-control')).toHaveCount(0)
    await expect(accountMenu.getByRole('group', { name: '主题' })).toBeVisible()
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: '添加来源' }).click()
    const drawer = page.getByRole('dialog', { name: '添加来源' })
    await expect(drawer).toBeVisible()
    await expect(drawer).toHaveAttribute('data-size', 'l')
    await drawer.getByLabel('来源名称').fill('Primary source')
    await drawer.getByLabel('来源类型').click()
    await drawer.getByRole('option', { name: '手动文本', exact: true }).click()
    await drawer.getByLabel('来源内容').fill('ss://YWVzLTEyOC1nY206cGFzc3dvcmQ@ss.example.com:8388#Primary')
    await drawer.getByRole('button', { name: '预览' }).click()
    await expect(drawer.getByText('已解析 1 个节点')).toBeVisible()
    await drawer.getByRole('button', { name: '保存来源' }).click()
    await expect(page.getByRole('row', { name: /Primary source/ })).toBeVisible()

    await page.getByRole('row', { name: /Primary source/ }).getByRole('button', { name: '更多操作' }).click()
    await page.getByRole('row', { name: /Primary source/ }).getByRole('button', { name: '编辑' }).click()
    const editDrawer = page.getByRole('dialog', { name: '编辑来源' })
    await expect(editDrawer).toBeVisible()
    await editDrawer.dispatchEvent('pointerdown')
    await expect(editDrawer).toBeVisible()
  })

  test('keeps an edit drawer open when Escape is pressed during save', async ({ page }) => {
    await loginAdmin(page)
    await openSources(page)
    await page.route('**/api/admin/catalog/sources/*/refresh', (route) => route.fulfill({
      status: 422, json: { error: { code: 'REMOTE_FETCH_FAILED', message: '远程来源请求失败' } },
    }))
    let finishSave!: () => void
    const saveGate = new Promise<void>((resolve) => { finishSave = resolve })
    await page.route('**/api/admin/catalog/sources', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      await saveGate
      await route.continue()
    })

    await page.getByRole('button', { name: '添加来源' }).click()
    const drawer = page.getByRole('dialog', { name: '添加来源' })
    await drawer.getByLabel('来源名称').fill('Slow source')
    await drawer.getByLabel('远程 URL').fill('https://slow.example.com/subscription')
    await drawer.getByRole('button', { name: '保存来源' }).click()
    await expect(drawer.getByRole('button', { name: '保存中' })).toBeVisible()
    await page.keyboard.press('Escape')
    const remainedOpen = await drawer.isVisible()
    finishSave()
    expect(remainedOpen).toBe(true)
  })

  test('loads a real local file when the source type is file', async ({ page }) => {
    await loginAdmin(page)
    await openSources(page)
    await page.getByRole('button', { name: '添加来源' }).click()
    const drawer = page.getByRole('dialog', { name: '添加来源' })
    await drawer.getByLabel('来源名称').fill('File source')
    await drawer.getByLabel('来源类型').click()
    await drawer.getByRole('option', { name: '文件导入', exact: true }).click()
    const content = 'ss://YWVzLTEyOC1nY206cGFzc3dvcmQ@file.example.com:8388#File'
    await drawer.locator('input[type="file"]').setInputFiles({ name: 'nodes.txt', mimeType: 'text/plain', buffer: Buffer.from(content) })
    await expect(drawer.getByLabel('来源内容')).toHaveValue(content)
    await drawer.getByRole('button', { name: '预览' }).click()
    await expect(drawer.getByText('已解析 1 个节点')).toBeVisible()
    await drawer.getByRole('button', { name: '取消' }).click()
  })

  test('keeps source filters and batch actions in the data section', async ({ page }) => {
    await loginAdmin(page)
    await page.setViewportSize({ width: 800, height: 800 })
    await openSources(page)
    await expect(page).toHaveURL(/\/admin\/upstream\?view=sources$/)
    const section = page.getByRole('region', { name: '远程订阅', exact: true })
    await expect(page.getByLabel('搜索来源')).toBeVisible()
    await expect(section.locator('.catalog-filters').getByLabel('来源状态')).toBeVisible()
    await expect(page.locator('.workspace-topbar')).not.toContainText('个节点')
    const table = section.locator('table')
    await expect(table).toBeVisible()
    const row = section.getByRole('row').nth(1)
    await row.getByRole('checkbox', { name: /选择来源/ }).check()
    const toolbar = section.getByRole('toolbar', { name: '批量操作' })
    await expect(toolbar).toBeVisible()
    await expect(page.getByLabel('搜索来源')).toBeVisible()
    await expect(section.locator('.catalog-filters').getByLabel('来源状态')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await expect(section.locator('.sp-table-summary')).toBeVisible()
    const filtersBox = await section.locator('.catalog-filters').boundingBox()
    const toolbarBox = await toolbar.boundingBox()
    expect(filtersBox).not.toBeNull()
    expect(toolbarBox).not.toBeNull()
    expect(filtersBox!.y + filtersBox!.height).toBeLessThanOrEqual(toolbarBox!.y + 1)
  })

  test('keeps source filters available when batch actions appear on narrow screens', async ({ page }) => {
    await loginAdmin(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/catalog/sources')
    const section = page.getByRole('region', { name: '远程订阅', exact: true })
    await section.getByRole('checkbox', { name: /选择来源/ }).first().check()
    await expect(section.getByRole('checkbox', { name: /选择来源/ }).first()).toBeChecked()
    const toolbar = section.getByRole('toolbar', { name: '批量操作' })
    await expect(toolbar).toBeVisible()
    await expect(section.locator('.catalog-filters')).toBeVisible()
    await expect(section.locator('.sp-table-summary')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })

  for (const width of [1280, 390]) {
    test(`refreshes all remote sources at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await loginAdmin(page)
      const lastSuccessAt = new Date(Date.now() + 60_000).toISOString()
      const sources = ['香港线路', '新加坡线路', '日本线路', '手动节点'].map((name, i) => ({
        id: `src_${i}`, name, type: i === 3 ? 'manual' : 'remote', enabled: true, warnings: [],
      }))
      const nodes = sources.map(source => ({ id: source.id, sourceIds: [source.id] }))
      await page.route('**/api/admin/catalog', route => route.fulfill({ json: { sources, nodes } }))
      const calls: string[] = []
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      await page.route('**/api/admin/catalog/sources/*/refresh', async route => {
        const id = route.request().url().split('/').at(-2)!
        calls.push(id)
        if (id === 'src_1') await gate
        await route.fulfill({ json: id === 'src_1'
          ? { success: false, source: { lastErrorCode: 'REMOTE_TIMEOUT' } }
          : { success: true, changes: { added: id === 'src_0' ? 2 : 1, removed: 1, updated: 3 }, filtered: 4, durationMs: 1200, lastSuccessAt } })
      })
      await page.goto('/catalog/sources')
      const all = page.getByRole('button', { name: '全部刷新', exact: true })
      await all.click()
      try {
        await expect(page.locator('.sp-toast').getByRole('status')).toHaveText('刷新中 2/3')
        const hongKong = page.getByRole('row', { name: /香港线路/ })
        await expect(hongKong.locator('td[data-label="名称"]')).toContainText('正常')
        await expect(hongKong).toContainText('上次更新 新增 2 · 删除 1 · 变化 3 · 过滤 4 · 刚刚')
        await expect(page.locator('th').filter({ hasText: /^状态$/ })).toHaveCount(0)
        await expect(all).toBeDisabled()
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        if (process.env.REFRESH_SHOTS) await page.screenshot({ path: `shots-refresh/${width}.png` })
      } finally {
        release()
      }
      await expect(page.locator('.sp-toast').getByRole('alert')).toHaveText(/刷新完成 · 2 成功 · 1 失败 · 新增 3 · 删除 2 · 变化 6 · 过滤 8 · .* 秒 · .* · 请求超时/)
      await expect(page.getByRole('row', { name: /新加坡线路/ })).toContainText('请求超时')
      expect(calls.sort()).toEqual(['src_0', 'src_1', 'src_2'])
    })

    test(`keeps the source layout fixed during refresh at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const source = { id: 'toast-source', name: 'Controlled refresh', type: 'remote', enabled: true, warnings: [] }
      await page.route('**/api/admin/catalog', route => route.fulfill({ json: { sources: [source, { ...source, id: 'other', name: 'Other remote' }], nodes: [], groups: [] } }))
      let finishRefresh!: () => void
      const refreshGate = new Promise<void>(resolve => { finishRefresh = resolve })
      let requests = 0
      await page.route('**/api/admin/catalog/sources/toast-source/refresh', async route => {
        requests++
        await refreshGate
        await route.fulfill({ json: { success: true, source } })
      })
      await loginAdmin(page)
      await expect(page).toHaveURL(/\/admin$/)
      await page.goto('/catalog/sources')

      const section = page.getByRole('region', { name: '远程订阅', exact: true })
      const row = section.getByRole('row', { name: /Controlled refresh/ })
      const title = page.getByRole('heading', { name: '上游供应', exact: true }).filter({ visible: true }).first()
      const filter = section.locator('.sources-toolbar')
      const coordinates = () => Promise.all([title, filter, row].map(locator =>
        locator.evaluate(element => {
          const { x, y, width, height } = element.getBoundingClientRect()
          return [x, y, width, height]
        })))
      const before = await coordinates()
      const expectFixedLayout = async () => {
        const after = await coordinates()
        for (const [index, rect] of before.entries()) {
          rect.forEach((coordinate, dimension) => expect(Math.abs(coordinate - after[index][dimension])).toBeLessThanOrEqual(1))
        }
      }

      const stack = page.locator('.sp-toast-stack')
      const toast = stack.locator('.sp-toast')
      if (width === 1280) await page.clock.install()
      await row.getByRole('button', { name: '更多操作' }).click()
      await row.getByRole('button', { name: '刷新', exact: true }).click()
      try {
        await expect(toast.getByRole('status')).toHaveText('刷新中 1/1')
        await expect(toast.getByRole('button', { name: '关闭通知' })).toHaveCount(0)
        await expect(section.getByRole('status')).toHaveCount(0)
        await expectFixedLayout()
        const bounds = (await stack.boundingBox())!
        const viewportBottom = page.viewportSize()!.height
        const inset = width < 768 ? 12 : 20
        expect(Math.abs(width - bounds.x - bounds.width - inset)).toBeLessThanOrEqual(1)
        expect(Math.abs(viewportBottom - bounds.y - bounds.height - inset)).toBeLessThanOrEqual(1)
        expect(bounds.width).toBeLessThanOrEqual(Math.min(420, width - 2 * inset))
        await expect(toast).toHaveCSS('font-size', '16px')
        await expect(toast.locator('.sp-toast-message > svg')).toHaveCSS('width', '22px')
        expect((await toast.boundingBox())!.width).toBeGreaterThanOrEqual(Math.min(320, width - 2 * inset))
        const inProgress = (await toast.elementHandle())!
        await expect(row.getByRole('button', { name: '更多操作' })).toBeDisabled()
        await expect(section.getByRole('row', { name: /Other remote/ }).getByRole('button', { name: '更多操作' })).toBeEnabled()
        await expect(section.getByRole('button', { name: '添加来源' })).toBeEnabled()
        finishRefresh()
        await expect(toast.getByRole('status')).toHaveText('刷新完成 · 1 成功')
        await expect(stack.locator('.sp-toast')).toHaveCount(1)
        expect(await inProgress.evaluate(element => element.isConnected)).toBe(true)
        expect(requests).toBe(1)
        await expectFixedLayout()
        const close = toast.getByRole('button', { name: '关闭通知' })
        if (width === 1280) {
          await toast.hover()
          await page.clock.fastForward(4000)
          await expect(toast).toBeVisible()
          await close.focus()
          await page.mouse.move(0, 0)
          await page.clock.fastForward(4000)
          await expect(toast).toBeVisible()
          await page.keyboard.press('Tab')
          await expect(close).not.toBeFocused()
          await page.clock.fastForward(3000)
        } else {
          await close.click()
        }
        await expect(toast).toHaveCount(0)
        await expectFixedLayout()
      } finally {
        finishRefresh()
      }
    })
  }

  test('keeps the latest successful refresh details after reload and failure', async ({ page }) => {
    await loginAdmin(page)
    const lastSuccessAt = new Date().toISOString()
    const changes = { added: 2, removed: 1, updated: 3 }
    const lastRefresh = { ...changes, filtered: 4, durationMs: 1200 }
    const source = { id: 'src_1', name: 'NovoNET', type: 'remote', enabled: true, warnings: [] }
    let saved: object = source
    await page.route('**/api/admin/catalog', route => route.fulfill({ json: { sources: [saved], nodes: [], revision: 1 } }))
    await page.route('**/api/admin/catalog/sources/src_1/refresh', async route => {
      if (saved === source) {
        saved = { ...source, lastSuccessAt, sync: { lastRefresh } }
        await route.fulfill({ json: { success: true, source: saved, changes, filtered: 4, durationMs: 1200, lastSuccessAt } })
      } else {
        saved = { ...saved, lastErrorCode: 'REMOTE_TIMEOUT' }
        await route.fulfill({ json: { success: false, source: saved } })
      }
    })
    await page.goto('/catalog/sources')
    const row = page.getByRole('row', { name: /NovoNET/ })
    const refresh = async () => {
      await row.getByRole('button', { name: '更多操作' }).click()
      await row.getByRole('button', { name: '刷新', exact: true }).click()
    }
    const toast = page.locator('.sp-toast')
    const note = row.getByText(/上次更新 新增 2 · 删除 1 · 变化 3 · 过滤 4/)
    await refresh()
    await expect(toast.getByRole('status')).toHaveText(/NovoNET 更新完成 · 新增 2 · 删除 1 · 变化 3 · 过滤 4 · 1\.2 秒 · \d{2}:\d{2}:\d{2}/)
    await expect(note.locator('time')).toHaveAttribute('datetime', lastSuccessAt)
    await page.reload()
    await expect(note).toBeVisible()
    await refresh()
    await expect(toast.getByRole('alert')).toHaveText('刷新未完成 · 1 失败 · 请求超时')
    await expect(row.getByText('需处理')).toBeVisible()
    await expect(note.locator('time')).toHaveAttribute('datetime', lastSuccessAt)
  })

  test('anchors the preview toast in the mobile modal and moves it back when the modal closes', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    let finishPreview!: () => void
    const previewGate = new Promise<void>(resolve => { finishPreview = resolve })
    await page.route('**/api/admin/catalog/preview', async route => {
      await previewGate
      await route.fulfill({ status: 422, json: { error: { code: 'IMPORT_ZERO_NODES', message: '未检测到可导入节点' } } })
    })
    await loginAdmin(page)
    await expect(page).toHaveURL(/\/admin$/)
    await page.goto('/catalog/sources')
    await page.getByRole('button', { name: '添加来源' }).click()
    const drawer = page.getByRole('dialog', { name: '添加来源' })
    await drawer.getByLabel('来源类型').click()
    await drawer.getByRole('option', { name: '手动文本', exact: true }).click()
    await drawer.getByLabel('来源内容').fill('invalid fixture')
    await drawer.getByRole('button', { name: '预览' }).click()
    try {
      const toast = drawer.locator('.sp-toast')
      await expect(toast.getByRole('status')).toHaveText('检测中')
      const viewportBottom = page.viewportSize()!.height
      const footer = drawer.locator('.sp-dialog-footer')
      const expectRightBottomAnchor = async (card: typeof toast, lowerEdge: number) => {
        const bounds = (await card.boundingBox())!
        expect(Math.abs(390 - bounds.x - bounds.width - 12)).toBeLessThanOrEqual(1)
        expect(Math.abs(lowerEdge - bounds.y - bounds.height - 12)).toBeLessThanOrEqual(1)
      }
      await expectRightBottomAnchor(toast, (await footer.boundingBox())!.y)

      await page.evaluate(() => {
        const dialog = document.createElement('dialog')
        dialog.id = 'toast-top-dialog'
        document.body.prepend(dialog)
        dialog.showModal()
      })
      const topDialog = page.locator('#toast-top-dialog')
      await expect(topDialog.getByRole('status')).toHaveText('检测中')
      await topDialog.evaluate((dialog: HTMLDialogElement) => { dialog.close(); dialog.remove() })
      await expect(toast.getByRole('status')).toHaveText('检测中')

      finishPreview()
      await expect(toast.getByRole('alert')).toHaveText('未检测到可导入节点')
      await drawer.getByRole('button', { name: '取消', exact: true }).click()
      await expectRightBottomAnchor(toast, (await footer.boundingBox())!.y)
      await drawer.getByRole('button', { name: '放弃更改' }).click()
      await expect(drawer).toHaveCount(0)
      const pageToast = page.locator('body > .sp-toast-stack .sp-toast')
      await expect(pageToast.getByRole('alert')).toHaveText('未检测到可导入节点')
      await expectRightBottomAnchor(pageToast, viewportBottom)
    } finally {
      finishPreview()
    }
  })

  test('continues batch refresh after failure and timeout, keeping the previous nodes', async ({ page }) => {
    await loginAdmin(page)
    const names = ['Unavailable source', 'Slow source', 'Healthy source']
    const sources = names.map((name, index) => ({
      id: `remote-${index}`, name, type: 'remote', enabled: true, warnings: [], lastErrorCode: '',
    }))
    const nodes = sources.map(source => ({ id: source.id, displayName: 'Last good', sourceIds: [source.id] }))
    sources.push({ id: 'manual', name: 'Manual fixture', type: 'manual', enabled: true, warnings: [], lastErrorCode: '' })
    await page.route('**/api/admin/catalog/sources/*/sync-runs', route => route.fulfill({ json: { runs: [] } }))
    const requests: string[] = []
    let finishSlow!: () => void
    const slowGate = new Promise<void>(resolve => { finishSlow = resolve })
    await page.route('**/api/admin/catalog/sources/*/refresh', async route => {
      const id = new URL(route.request().url()).pathname.split('/').at(-2)
      const source = sources.find(item => item.id === id)!
      requests.push(source.name)
      if (source.name === names[2]) {
        nodes.push({ id: 'new-node', displayName: 'New node', sourceIds: [source.id] })
        await route.fulfill({ json: { success: true, source } })
      } else {
        if (source.name === names[1]) await slowGate
        source.lastErrorCode = source.name === names[0] ? 'REMOTE_HTTP_ERROR' : 'REMOTE_TIMEOUT'
        await route.fulfill({ json: { success: false, source } })
      }
    })
    await page.route('**/api/admin/catalog', route => route.fulfill({ json: { sources, nodes, groups: [] } }))
    await page.goto('/catalog/sources')
    const section = page.getByRole('region', { name: '远程订阅', exact: true })
    await section.getByRole('checkbox', { name: '选择全部来源' }).check()
    const toolbar = section.getByRole('toolbar', { name: '批量操作' })
    const refresh = toolbar.getByRole('button', { name: '刷新' })
    await refresh.click()
    try {
      await expect(page.locator('.sp-toast').getByRole('status')).toHaveText('刷新中 2/3')
      await expect(section.getByRole('status')).toHaveText('已选择 4 项')
      await expect(toolbar.locator('.batch-progress')).toHaveCount(0)
      await expect(refresh).toBeDisabled()
    } finally {
      finishSlow()
    }
    await expect(page.locator('.sp-toast').getByRole('alert')).toHaveText('刷新完成 · 1 成功 · 2 失败 · 1 跳过 · 来源返回错误，请检查地址与鉴权、请求超时')
    await expect(section.getByRole('alert')).toHaveCount(0)
    expect([...requests].sort()).toEqual([...names].sort())
    for (const name of names.slice(0, 2)) {
      const row = section.getByRole('row', { name: new RegExp(name) })
      await expect(row).toContainText('需处理')
      await expect(row.getByRole('button', { name: `预览 ${name} 的节点` })).toHaveText('1 个节点')
    }
    await expect(section.getByRole('button', { name: '预览 Healthy source 的节点' })).toHaveText('2 个节点')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    for (const [name, reason] of [[names[0], '来源返回错误，请检查地址与鉴权'], [names[1], '请求超时']]) {
      const row = section.getByRole('row', { name: new RegExp(name) })
      await row.getByRole('button', { name: '更多操作' }).click()
      await row.getByRole('button', { name: '编辑' }).click()
      const drawer = page.getByRole('dialog', { name: '编辑来源' })
      await drawer.getByText('同步详情', { exact: true }).click()
      await expect(drawer.getByText(`${name}：${reason}`)).toBeVisible()
      await drawer.getByRole('button', { name: '取消', exact: true }).click()
    }
  })

  test('allows safe edits to remote source settings without exposing stored secrets', async ({ page }) => {
    await loginAdmin(page)
    const now = new Date().toISOString()
    const source = { id: 'src_42', name: 'Remote source', type: 'remote', enabled: true, keepOnFailure: true, refreshIntervalMinutes: 60, remoteHost: 'remote.example.com', warnings: [], updatedAt: now, createdAt: now }
    let updateBody: Record<string, unknown> | null = null
    await page.route('**/api/admin/catalog', (route) => route.fulfill({ json: { schemaVersion: 2, revision: 1, updatedAt: now, sources: [source], nodes: [], groups: [] } }))
    await page.route('**/api/admin/catalog/sources/src_42', async (route) => {
      if (route.request().method() === 'PUT') {
        updateBody = route.request().postDataJSON() as Record<string, unknown>
        await route.fulfill({ json: { success: true, source } })
      } else await route.continue()
    })
    await page.goto('/catalog/sources')
    const drawer = page.getByRole('dialog', { name: '编辑来源' })
    const row = page.getByRole('row', { name: /Remote source/ })
    await row.getByRole('button', { name: '更多操作' }).click()
    await row.getByRole('button', { name: '编辑' }).click()
    await drawer.getByText('高级设置', { exact: true }).click()
    await drawer.getByRole('button', { name: '同步失败时保留上次成功导入的节点' }).click()
    await expect(drawer.getByRole('note', { name: '同步失败时保留上次成功导入的节点' })).toBeVisible()
    await expect(drawer.getByLabel('远程 URL')).toHaveValue('')
    await expect(drawer.getByRole('textbox', { name: '请求头', exact: true })).toHaveValue('')
    await drawer.getByLabel('远程 URL').fill('https://new.example.com/source')
    await drawer.getByRole('textbox', { name: '请求头', exact: true }).fill('{}')
    await drawer.getByLabel('同步超期基准').fill('120')
    await drawer.getByLabel('导入格式').click()
    await drawer.getByRole('option', { name: 'Mihomo' }).click()
    await drawer.getByRole('button', { name: '保存修改' }).click()
    await expect.poll(() => updateBody).toEqual({
      name: 'Remote source', enabled: true, url: 'https://new.example.com/source', headers: {},
      refreshIntervalMinutes: 120, formatOverride: 'mihomo',
    })
  })

  test('keeps the remote source settings after the automatic first refresh fails', async ({ page }) => {
    await loginAdmin(page)
    const now = new Date().toISOString()
    const source = { id: 'src_43', name: 'Failing remote', type: 'remote', enabled: true, refreshIntervalMinutes: 60, warnings: [], updatedAt: now, createdAt: now }
    let created = false
    await page.route('**/api/admin/catalog/sources', async (route) => {
      created = true
      await route.fulfill({ status: 201, json: { success: true, source } })
    })
    let finishRefresh!: () => void
    const refreshGate = new Promise<void>(resolve => { finishRefresh = resolve })
    await page.route('**/api/admin/catalog/sources/src_43/refresh', async route => {
      await refreshGate
      await route.fulfill({ status: 422, json: { error: { code: 'REMOTE_FETCH_FAILED', message: '远程来源请求失败' } } })
    })
    await page.route('**/api/admin/catalog', (route) => route.fulfill({ json: {
      schemaVersion: 2, revision: 1, updatedAt: now, sources: created ? [source] : [], nodes: [], groups: [],
    } }))
    await page.goto('/catalog/sources')
    await page.getByRole('button', { name: '添加来源' }).click()
    const drawer = page.getByRole('dialog', { name: '添加来源' })
    await drawer.getByLabel('来源名称').fill('Failing remote')
    await drawer.getByLabel('远程 URL').fill('https://remote.example.com/source')
    await drawer.getByRole('button', { name: '保存来源' }).click()
    const toast = page.locator('body > .sp-toast-stack .sp-toast')
    try {
      await expect(drawer).toHaveCount(0)
      await expect(toast.getByRole('status')).toHaveText('刷新中 1/1')
    } finally {
      finishRefresh()
    }
    await expect(toast.getByRole('alert')).toHaveText('刷新未完成 · 1 失败 · 远程来源请求失败')
    await expect(page.getByRole('row', { name: /Failing remote/ })).toBeVisible()
  })

  test('filters nodes and batch disables a selected node', async ({ page }) => {
    await loginAdmin(page)
    await openSidebarPage(page, '节点目录')
    await expect(page).toHaveURL(/\/admin\/nodes$/)
    await expect(page.getByRole('heading', { name: '节点目录', exact: true })).toBeVisible()
    const nodeSection = page.locator('section[aria-labelledby="nodes-title"]')
    await expect(page.getByLabel('搜索节点')).toBeVisible()
    await expect(page.locator('.page-toolbar[aria-label="节点筛选"]')).toHaveCount(0)
    await expect(nodeSection.locator('.sp-table-summary')).toBeVisible()

    await page.getByLabel('搜索节点').fill('Primary')
    const row = page.getByRole('row', { name: /Primary/ })
    await expect(row).toBeVisible()
    await row.getByRole('checkbox', { name: /选择节点/ }).check()
    await expect(page.getByRole('toolbar', { name: '批量操作' })).toContainText('已选择 1 项')
    await page.getByRole('toolbar', { name: '批量操作' }).getByRole('button', { name: '停用' }).click()
    const confirm = page.getByRole('dialog', { name: '停用节点' })
    await expect(confirm).toBeVisible()
    await confirm.dispatchEvent('pointerdown')
    await expect(confirm).toBeVisible()
    await confirm.getByRole('button', { name: '停用', exact: true }).click()
    await expect(row.getByText('已停用')).toBeVisible()
  })

  test('paginates nodes and shows source node counts', async ({ page }) => {
    await loginAdmin(page)
    const now = new Date().toISOString()
    const source = { id: 'many-source', name: 'Many source', type: 'manual', enabled: true, warnings: [], updatedAt: now, createdAt: now }
    const nodes = Array.from({ length: 25 }, (_, index) => ({
      id: `many-node-${index}`,
      protocol: 'ss',
      displayName: `Many node ${index + 1}`,
      server: `node-${index + 1}.example.com`,
      port: 8388,
      sourceIds: [source.id],
      enabled: true,
      retained: false,
      order: index,
      updatedAt: now,
      createdAt: now,
    }))
    await page.route('**/api/admin/catalog', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ schemaVersion: 2, revision: 1, updatedAt: now, sources: [source], nodes, groups: [] }),
    }))

    await page.goto('/catalog/nodes')
    const section = page.locator('section[aria-labelledby="nodes-title"]')
    await expect(section.locator('tbody tr')).toHaveCount(20)
    await expect(section.getByRole('columnheader', { name: '序号' })).toBeVisible()
    await expect(section.locator('tbody tr').first().getByRole('cell').nth(1)).toHaveText('1')
    await expect(section.getByText('1 / 2 页')).toBeVisible()
    await section.getByLabel('选择当前页节点').check()
    await expect(section.getByRole('toolbar', { name: '批量操作' })).toContainText('已选择 20 项')
    await expect(section.locator('tbody tr')).toHaveCount(20)
    await section.getByRole('button', { name: '下一页' }).click()
    await expect(section.locator('tbody tr').first().getByRole('cell').nth(1)).toHaveText('21')
    await section.getByText('更多筛选', { exact: true }).click()
    await section.getByLabel('每页显示').click()
    await section.getByRole('option', { name: '50', exact: true }).click()
    await expect(section.locator('tbody tr')).toHaveCount(25)
    await expect(section.getByText('1 / 1 页')).toBeVisible()

    await page.goto('/catalog/sources')
    await expect(page.getByRole('columnheader', { name: '节点' })).toBeVisible()
    await expect(page.getByRole('row', { name: /Many source/ }).getByRole('cell').nth(4)).toHaveText('25')
  })

  test('adds invite-code batch controls while keeping the administrator from being disabled', async ({ page }) => {
    await loginAdmin(page)
    await sidebar(page).getByRole('link', { name: '用户管理', exact: true }).click()
    await expect(page).toHaveURL(/\/admin\/users$/)
    const topbar = page.locator('.workspace-topbar')
    await expect(topbar.getByRole('heading', { name: '用户管理', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '创建邀请', exact: true })).toHaveCount(0)
    await expect(page.getByLabel('邀请用户名')).toHaveCount(0)
    expect(await topbar.evaluate((element) => getComputedStyle(element).height)).toBe('53px')

    const adminRow = page.getByRole('row', { name: /admin/ })
    await adminRow.getByLabel('admin 的操作').click()
    await expect(adminRow.getByRole('menuitem', { name: '停用' })).toBeDisabled()
    await page.keyboard.press('Escape')

    await topbar.getByRole('navigation', { name: '用户管理导航' }).getByRole('link', { name: '邀请' }).click()
    await expect(page).toHaveURL(/\/admin\/users\/invites$/)
    await expect(page.getByRole('heading', { name: '注册邀请码' })).toBeVisible()
    await expect(page.getByLabel('邀请用户名')).toHaveCount(0)
    const codes = page.getByRole('checkbox', { name: /选择邀请码/ })
    const previousCount = await codes.count()
    await page.getByRole('button', { name: '创建邀请码' }).click()
    await page.getByRole('button', { name: '批量单次' }).click()
    await page.getByLabel('生成数量').fill('2')
    await page.getByRole('button', { name: '生成邀请码' }).click()
    const result = page.getByRole('dialog', { name: '邀请码已生成' })
    await expect(result.getByRole('button', { name: '关闭', exact: true })).toBeEnabled()
    await result.getByRole('button', { name: '完成' }).click()
    await expect(result).toBeHidden()
    await expect(codes).toHaveCount(previousCount + 2)
    await codes.nth(0).check()
    await codes.nth(1).check()
    const toolbar = page.getByRole('toolbar', { name: '批量操作' })
    await expect(toolbar).toContainText('已选择 2 项')
    await page.setViewportSize({ width: 390, height: 844 })
    const more = toolbar.getByRole('button', { name: '更多批量操作' })
    await expect(more).toBeVisible()
    await more.click()
    await toolbar.locator('.batch-more-menu').getByRole('button', { name: '停用' }).click()
    const confirm = page.getByRole('dialog', { name: '停用邀请码' })
    await confirm.dispatchEvent('pointerdown')
    await expect(confirm).toBeVisible()
    await confirm.getByRole('button', { name: '取消' }).click()
  })

  test('keeps the password reset dialog open while its request is running', async ({ page }) => {
    await loginAdmin(page)
    await expect(page).toHaveURL(/\/admin$/)
    const api = async (method: 'PUT' | 'POST', path: string, data: Record<string, unknown>) => {
      const result = await page.evaluate(async ({ method, path, data }) => {
        const response = await fetch(path, {
          method,
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        })
        return { ok: response.ok, status: response.status, body: await response.text() }
      }, { method, path, data })
      expect(result.ok, `${method} ${path} returned ${result.status} ${result.body}`).toBe(true)
      return (result.body ? JSON.parse(result.body) : {}) as Record<string, any>
    }
    await api('PUT', '/api/admin/system/registration', { mode: 'invite' })
    const invite = await api('POST', '/api/admin/invitations', { type: 'batch', count: 1 })
    const code = await seedRegisterVerification('reset-target@example.com')
    const redeemed = await api('POST', '/api/register', {
      username: 'reset-target', code,
      password: 'reset target password',
      email: 'reset-target@example.com',
      inviteCode: String(invite.invitations[0].code),
    })
    expect(redeemed.user?.id).toBeTruthy()
    await api('POST', '/api/login', { username: 'admin', password: 'correct horse battery staple' })
    await page.goto('/users')

    let finishReset!: () => void
    const resetGate = new Promise<void>((resolve) => { finishReset = resolve })
    await page.route('**/api/admin/users/*/reset-password', async (route) => {
      await resetGate
      await route.continue()
    })
    const row = page.getByRole('row', { name: /reset-target/ })
    await row.getByLabel('reset-target 的操作').click()
    await row.getByRole('menuitem', { name: '重置密码' }).click()
    const dialog = page.getByRole('dialog', { name: '重置密码' })
    await dialog.getByLabel('新密码', { exact: true }).fill('new reset target password')
    await dialog.getByLabel('确认新密码').fill('new reset target password')
    await dialog.getByRole('button', { name: '确认重置' }).click()
    await expect(dialog.getByRole('button', { name: '确认重置' })).toBeDisabled()
    await page.keyboard.press('Escape')
    const remainedOpen = await dialog.isVisible()
    finishReset()
    expect(remainedOpen).toBe(true)
  })
})
