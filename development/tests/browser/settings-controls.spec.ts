import { expect, test, type Page } from '@playwright/test'

const path = '/api/admin/system/user-navigation'
const settings = '/system/user-navigation'
const admin = { id: 'settings-admin', username: 'admin', role: 'admin', enabled: true }
const defaults = ['home', 'subscriptions', 'nodes', 'me']
const defaultConfig = {
  schemaVersion: 1,
  revision: 7,
  items: defaults,
  defaultItems: defaults,
  modules: { knowledge: true, downloads: false },
}

async function mockAdmin(page: Page) {
  await page.route('**/api/**', route => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname === '/api/bootstrap') return route.fulfill({ json: { initialized: true, user: admin } })
    if (pathname === '/api/account/profile') return route.fulfill({ json: { user: admin, avatar: { url: '' }, session: null } })
    // The unified user-settings page hosts the dock editor; keep its own loads healthy.
    if (pathname === '/api/admin/system/user-settings') {
      return route.fulfill({ json: { schemaVersion: 1, revision: 0, fields: {} } })
    }
    if (pathname === '/api/admin/system/home-shortcuts') {
      return route.fulfill({ json: { schemaVersion: 1, revision: 0, items: [], defaultItems: [], modules: { knowledge: true, downloads: false } } })
    }
    return route.fulfill({ status: 404, json: {} })
  })
}

test('shows pending save, prevents another submission and allows editing and retry after failure', async ({ page }) => {
  await mockAdmin(page)
  let writes = 0
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**' + path, async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: defaultConfig })
    writes++
    const body = route.request().postDataJSON()
    expect(body.expectedRevision).toBe(7)
    if (writes === 1) {
      expect(body.items).toEqual(['subscriptions', 'home', 'nodes', 'me'])
      await held
      return route.fulfill({ status: 500, json: { error: { code: 'SAVE_FAILED' } } })
    }
    expect(body.items).toEqual(['subscriptions', 'home', 'me'])
    return route.fulfill({ json: { ...defaultConfig, revision: 8, items: body.items } })
  })

  await page.goto(settings)
  await expect(page).toHaveURL(/\/system\/user-settings#user-settings-navigation$/)
  const editor = page.locator('#user-settings-navigation')
  const save = editor.getByRole('button', { name: '保存', exact: true })
  const preview = editor.getByRole('navigation', { name: '底栏预览' }).locator('.dock-item')
  await expect(save).toBeDisabled()
  await expect(editor.getByRole('button', { name: '上移首页' })).toBeDisabled()
  await expect(editor.getByRole('button', { name: '下移节点' })).toBeDisabled()
  const down = editor.getByRole('button', { name: '下移首页' })
  await down.focus()
  await expect(down).toBeFocused()
  await down.press('Enter')
  await expect(preview).toHaveText(['订阅', '首页', '节点', '我的'])
  try {
    await save.click()
    await expect(save).toHaveAttribute('aria-busy', 'true')
    await expect(save).toBeDisabled()
    await expect(editor.getByRole('button', { name: '恢复默认' })).toBeDisabled()
    await expect(editor.getByRole('button', { name: '移除节点' })).toBeDisabled()
    await expect(page.getByRole('status').filter({ hasText: '正在保存用户移动端底栏' })).toBeVisible()
    await save.evaluate(button => (button as HTMLButtonElement).click())
    await expect.poll(() => writes).toBe(1)
  } finally {
    release()
  }

  await expect(page.getByRole('alert').filter({ hasText: '保存失败，草稿已保留' })).toBeVisible()
  await expect(preview).toHaveText(['订阅', '首页', '节点', '我的'])
  await editor.getByRole('button', { name: '移除节点' }).click()
  await save.click()
  await expect(page.getByText('用户移动端底栏已保存')).toBeVisible()
  await expect(preview).toHaveText(['订阅', '首页', '我的'])
  await expect(save).toBeDisabled()
  expect(writes).toBe(2)
})

test('preserves a stale draft and filters a disabled module from the preview', async ({ page }) => {
  await mockAdmin(page)
  const config = { ...defaultConfig, items: ['downloads', 'home', 'nodes', 'me'] }
  const current = { ...config, revision: 8, items: ['home', 'nodes', 'me'] }
  let writes = 0
  await page.route('**' + path, route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: config })
    const body = route.request().postDataJSON()
    expect(body.items).toEqual(['downloads', 'nodes', 'home', 'me'])
    if (++writes === 1) {
      expect(body.expectedRevision).toBe(7)
      return route.fulfill({ status: 409, json: { error: { code: 'CONFLICT', details: { current } } } })
    }
    expect(body.expectedRevision).toBe(8)
    return route.fulfill({ json: { ...current, revision: 9, items: body.items } })
  })

  await page.goto(settings)
  const editor = page.locator('#user-settings-navigation')
  const preview = editor.getByRole('navigation', { name: '底栏预览' })
  await expect(page.getByText('模块停用，用户暂不可见')).toBeVisible()
  await expect(preview.getByRole('link')).toHaveCount(0)
  await expect(preview.locator('.dock-item')).toHaveText(['首页', '节点', '我的'])
  await editor.getByRole('button', { name: '上移节点' }).click()
  const save = editor.getByRole('button', { name: '保存', exact: true })
  await save.click()
  await expect(page.getByText('最新顺序：首页、节点、我的')).toBeVisible()
  await expect(save).toBeDisabled()
  await expect(preview.locator('.dock-item')).toHaveText(['节点', '首页', '我的'])
  await editor.getByRole('button', { name: '保留草稿并采用最新版本' }).click()
  await expect(preview.locator('.dock-item')).toHaveText(['节点', '首页', '我的'])
  await save.click()
  await expect(page.getByText('用户移动端底栏已保存')).toBeVisible()
  expect(writes).toBe(2)
})

test.describe('touch and keyboard settings controls', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 844 } })

  test('retries reading, identifies a field error and returns focus after canceling leave', async ({ page }) => {
    await mockAdmin(page)
    let readFails = true
    await page.route('**' + path, route => {
      if (readFails) return route.fulfill({ status: 500, json: {} })
      return route.fulfill({ json: { ...defaultConfig, items: ['home', 'me'] } })
    })

    await page.goto(settings)
    const editor = page.locator('#user-settings-navigation')
    await expect(page.getByRole('alert').filter({ hasText: '加载用户导航失败' })).toBeVisible()
    readFails = false
    await editor.getByRole('button', { name: '重试', exact: true }).tap()
    const remove = editor.getByRole('button', { name: '移除首页' })
    const bounds = await remove.boundingBox()
    expect(bounds?.width).toBeGreaterThanOrEqual(44)
    expect(bounds?.height).toBeGreaterThanOrEqual(44)
    await remove.tap()
    const group = page.getByRole('group', { name: '添加板块' })
    await expect(group).toHaveAccessibleDescription('请至少添加一个入口')
    await expect(group.getByRole('alert')).toBeVisible()
    await expect(editor.getByRole('button', { name: '保存', exact: true })).toBeDisabled()
    await group.getByRole('button', { name: '添加节点' }).tap()
    await expect(group.getByRole('alert')).toHaveCount(0)
    await expect(editor.getByRole('button', { name: '保存', exact: true })).toBeEnabled()
    expect(await page.locator('.workspace-content').evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)

    const notices = page.getByRole('link', { name: '公告' })
    await notices.focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: '离开用户导航设置？' })
    await expect(dialog.getByRole('button', { name: '继续编辑' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(notices).toBeFocused()
    await expect(editor.getByRole('button', { name: '移除节点' })).toBeVisible()
    await page.keyboard.press('Enter')
    await dialog.getByRole('button', { name: '离开', exact: true }).tap()
    await expect(page).toHaveURL(/\/operations\/notices$/)
  })
})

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
