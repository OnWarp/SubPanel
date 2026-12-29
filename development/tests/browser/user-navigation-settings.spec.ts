import { seedRegisterVerification } from './verification-fixture'
import { expect, test, type Page } from '@playwright/test'

const adminPath = '/api/admin/system/user-navigation'
const defaults = ['home', 'subscriptions', 'nodes', 'me']
const labels = ['首页', '订阅', '节点', '我的']
const published = ['tickets', 'subscriptions', 'me']
const password = 'correct horse battery staple'

async function signIn(page: Page, username: string, secret = password) {
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill(username)
  await page.getByLabel('密码', { exact: true }).fill(secret)
  await page.getByRole('button', { name: '登录', exact: true }).click()
}

test('publishes from mobile settings, handles a stale tab and preserves the user directory and desktop sidebar', async ({ page, browser, baseURL }) => {
  test.setTimeout(60_000)
  const origin = new URL(baseURL!).origin
  const headers = { origin }
  const put = (data: object) => page.request.put(adminPath, { headers, data })
  if (!(await (await page.request.get('/api/bootstrap')).json()).initialized) {
    expect((await page.request.post('/api/setup', {
      headers, data: { username: 'admin', password, setupSecret: process.env.BOOTSTRAP_SECRET },
    })).status()).toBe(201)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await signIn(page, 'admin')
  await expect(page).toHaveURL(/\/dashboard$/)

  const first = await (await page.request.get(adminPath)).json()
  if (JSON.stringify(first.items) !== JSON.stringify(defaults)) {
    expect((await put({ expectedRevision: first.revision, items: defaults })).ok()).toBe(true)
  }
  await page.getByRole('navigation', { name: '管理快捷入口' }).getByRole('link', { name: '设置' }).click()
  await page.getByRole('navigation', { name: '系统设置导航' }).getByRole('link', { name: '用户端设置' }).click()
  // The legacy entry redirects to the navigation section of the unified page.
  await page.goto('/system/user-navigation')
  await expect(page).toHaveURL(/\/system\/user-settings#user-settings-navigation$/)
  const editor = page.locator('#user-settings-navigation')
  const save = editor.getByRole('button', { name: '保存', exact: true })
  const preview = editor.getByRole('navigation', { name: '底栏预览' }).locator('.dock-item')
  await expect(preview).toHaveText(labels)
  await expect(save).toBeDisabled()

  const stale = await page.context().newPage()
  await stale.goto('/system/user-navigation')
  await expect(stale).toHaveURL(/\/system\/user-settings#user-settings-navigation$/)
  await stale.locator('#user-settings-navigation').getByRole('button', { name: '移除节点' }).click()
  await editor.getByRole('button', { name: '移除首页' }).click()
  await editor.getByRole('button', { name: '移除节点' }).click()
  await editor.getByRole('button', { name: '添加工单' }).click()
  await editor.getByRole('button', { name: '上移工单' }).click()
  await expect(preview).toHaveText(['工单', '订阅', '我的'])
  expect(await (await page.request.get(adminPath)).json()).toMatchObject({ items: defaults })
  const saved = page.waitForResponse(response => response.url().endsWith(adminPath) && response.request().method() === 'PUT')
  await save.click()
  expect((await saved).status()).toBe(200)

  const rejected = stale.waitForResponse(response => response.url().endsWith(adminPath) && response.request().method() === 'PUT')
  await stale.locator('#user-settings-navigation').getByRole('button', { name: '保存', exact: true }).click()
  expect((await rejected).status()).toBe(409)
  await expect(stale.getByText(/最新顺序.*工单、订阅、我的/)).toBeVisible()
  const staleEditor = stale.locator('#user-settings-navigation')
  await expect(staleEditor.getByRole('navigation', { name: '底栏预览' }).locator('.dock-item')).toHaveText(['首页', '订阅', '我的'])
  await staleEditor.getByRole('button', { name: '重新载入' }).click()
  await expect(staleEditor.getByRole('navigation', { name: '底栏预览' }).locator('.dock-item')).toHaveText(['工单', '订阅', '我的'])

  expect((await page.request.put('/api/admin/system/registration', { headers, data: { mode: 'invite' } })).ok()).toBe(true)
  const invite = await page.request.post('/api/admin/invitations', { headers, data: { type: 'batch', count: 1 } })
  expect(invite.status()).toBe(201)
  const { invitations: [{ code }] } = await invite.json()
  const memberContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } })
  try {
    const member = await memberContext.newPage()
    const user = { username: 'navigation-reader', password: 'navigation reader password' }
    expect((await member.request.post('/api/register', {
      headers, data: { ...user, email: 'navigation-reader@example.com', code: await seedRegisterVerification('navigation-reader@example.com'), inviteCode: code },
    })).status()).toBe(201)
    expect((await member.request.post('/api/account/logout', { headers, data: {} })).ok()).toBe(true)
    await signIn(member, user.username, user.password)
    const dock = member.getByRole('navigation', { name: '快捷导航' })
    await expect(dock.getByRole('link')).toHaveText(['工单', '订阅', '我的'])
    await dock.getByRole('link', { name: '我的' }).click()
    await member.getByRole('navigation', { name: '常用功能' }).getByRole('link', { name: '节点' }).click()
    await expect(member).toHaveURL(/\/nodes$/)
    const revision = (await (await page.request.get(adminPath)).json()).revision
    expect((await member.request.put(adminPath, { headers, data: { expectedRevision: revision, items: defaults } })).status()).toBe(403)

    await memberContext.setOffline(true)
    const offlineRead = member.waitForEvent('requestfailed', request => request.url().endsWith('/api/user/navigation'))
    await member.evaluate(() => window.dispatchEvent(new Event('focus')))
    await offlineRead
    await expect(dock.getByRole('link')).toHaveText(['工单', '订阅', '我的'])
    await memberContext.setOffline(false)
    await member.setViewportSize({ width: 1200, height: 900 })
    await expect(member.getByRole('navigation', { name: '主导航', exact: true }).getByRole('link')).toHaveText(labels)
  } finally {
    await memberContext.close()
  }

  await editor.getByRole('button', { name: '恢复默认' }).click()
  await expect(preview).toHaveText(labels)
  const current = await (await page.request.get(adminPath)).json()
  expect(current.items).toEqual(published)
  await page.route('**' + adminPath, route => route.abort())
  await save.click()
  await expect(page.getByRole('alert')).toContainText('草稿已保留')
  await expect(preview).toHaveText(labels)
  await page.unroute('**' + adminPath)
  await page.route('**' + adminPath, async route => {
    if (route.request().method() !== 'PUT') return route.continue()
    expect((await route.fetch()).status()).toBe(200)
    await route.abort()
  })
  await save.click()
  await expect(page.getByRole('status').filter({ hasText: '用户移动端底栏已保存' })).toBeVisible()
  expect(await (await page.request.get(adminPath)).json()).toMatchObject({ revision: current.revision + 1, items: defaults })
})

test('protects newer configurations, restores damaged settings and warns before leaving a draft', async ({ page }) => {
  const admin = { id: 'admin', username: 'admin', role: 'admin', enabled: true }
  const modules = { knowledge: true, downloads: false }
  let config: { schemaVersion: number; revision: number; items: unknown } = {
    schemaVersion: 2, revision: 1, items: ['future', 'me'],
  }
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/bootstrap') return route.fulfill({ json: { initialized: true, user: admin } })
    if (path === '/api/admin/system/user-settings') {
      // The unified page shell: empty fields render every control at its default.
      return route.fulfill({ json: { schemaVersion: 1, revision: 0, fields: {} } })
    }
    if (path === '/api/admin/system/home-shortcuts') {
      return route.fulfill({ json: { schemaVersion: 1, revision: 0, items: [], defaultItems: [], modules } })
    }
    if (path === adminPath) {
      if (route.request().method() === 'PUT') {
        expect(route.request().postDataJSON()).toEqual({ expectedRevision: 2, items: defaults })
        config = { schemaVersion: 1, revision: 3, items: defaults }
      }
      return route.fulfill({ json: { ...config, modules, defaultItems: defaults } })
    }
    return route.fulfill({ status: 404, json: {} })
  })
  await page.goto('/system/user-navigation')
  await expect(page).toHaveURL(/\/system\/user-settings#user-settings-navigation$/)
  const editor = page.locator('#user-settings-navigation')
  await expect(page.getByText(/当前仅可查看/)).toBeVisible()
  await expect(editor.getByRole('button', { name: '保存', exact: true })).toHaveCount(0)

  config = { schemaVersion: 1, revision: 2, items: null }
  await page.reload()
  const save = editor.getByRole('button', { name: '保存', exact: true })
  await expect(save).toBeDisabled()
  await editor.getByRole('button', { name: '恢复默认' }).click()
  await expect(editor.getByRole('navigation', { name: '底栏预览' }).locator('.dock-item')).toHaveText(labels)
  await save.click()
  await expect(page.getByText('用户移动端底栏已保存')).toBeVisible()

  config = { schemaVersion: 1, revision: 4, items: ['downloads', 'home', 'me'] }
  await page.reload()
  await expect(page.getByText('模块停用，用户暂不可见')).toBeVisible()
  await editor.getByRole('button', { name: '恢复默认' }).click()
  await page.getByRole('link', { name: '设置', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '离开用户导航设置？' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '继续编辑' }).click()
  await expect(editor.getByRole('navigation', { name: '底栏预览' }).locator('.dock-item')).toHaveText(labels)
})

test('starts from defaults when navigation is unavailable and checks capabilities for each account', async ({ page }) => {
  const users = ['first', 'second'].map(id => ({ id, username: id, role: 'user', enabled: true }))
  let user: (typeof users)[number] | null = users[0]
  let unavailable = true
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    switch (path) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user } })
      case '/api/login':
        user = users[1]
        return route.fulfill({ json: { user } })
      case '/api/account/logout':
        user = null
        return route.fulfill({ json: { ok: true } })
      case '/api/user/navigation':
        return unavailable ? route.abort() : route.fulfill({ json: { schemaVersion: 1, revision: 1, items: ['knowledge', 'downloads', 'me'] } })
      case '/api/apps':
        return route.fulfill({ json: { downloadsEnabled: user?.id === 'first', apps: [] } })
      case '/api/kb':
        return user?.id === 'first' ? route.fulfill({ json: { categories: [] } }) : route.fulfill({ status: 403, json: {} })
      default:
        return route.fulfill({ status: 404, json: {} })
    }
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/me')
  const dock = page.getByRole('navigation', { name: '快捷导航' }).getByRole('link')
  await expect(dock).toHaveText(labels)
  unavailable = false
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(dock).toHaveText(['知识库', '下载', '我的'])

  await page.setViewportSize({ width: 1200, height: 900 })
  await page.locator('.sidebar .user-center summary').click()
  await page.getByRole('button', { name: '退出登录' }).click()
  await expect(page).toHaveURL(/\/login$/)
  await page.setViewportSize({ width: 390, height: 844 })
  await signIn(page, 'second')
  await expect(page).toHaveURL(/\/home$/)
  await expect(dock).toHaveText(['首页', '我的'])
})
