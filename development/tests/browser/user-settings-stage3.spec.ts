import { seedRegisterVerification } from './verification-fixture'
import { expect, test, type Page } from '@playwright/test'

// User-facing subscription links, node navigation and node view settings.
const adminPath = '/api/admin/system/user-settings'
const adminPassword = 'correct horse battery staple'
const userPassword = 'stage3 user password 123'
const nodeLine = `ss://${btoa('aes-128-gcm:password')}@user.example.com:8388#UserNode`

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

async function post(page: Page, path: string, data: Record<string, unknown>, method: 'POST' | 'PUT' = 'POST') {
  const result = await page.evaluate(async ({ method, path, data }) => {
    const response = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
    return { status: response.status, body: await response.text() }
  }, { method, path, data })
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

// Register a user and give it one active plan with one node, so /subscriptions
// and /nodes have real content. Registration happens in a throwaway context so
// the admin session in the main page survives.
async function provisionUser(page: Page, browser: import('@playwright/test').Browser, baseURL: string, username: string) {
  const headers = { origin: new URL(baseURL).origin }
  await page.request.put('/api/admin/system/registration', { headers, data: { mode: 'invite' } })
  const invitations = await page.request.post('/api/admin/invitations', { headers, data: { type: 'batch', count: 1 } })
  const inviteCode = (await invitations.json()).invitations[0].code as string
  const regPage = await browser.newPage({ baseURL })
  try {
    const registered = await regPage.request.post('/api/register', {
      headers, data: { username, password: userPassword, email: `${username}@example.com`, code: await seedRegisterVerification(`${username}@example.com`), inviteCode },
    })
    expect(registered.status()).toBe(201)
    var userId = (await registered.json()).user.id as string
  } finally {
    await regPage.close()
  }
  await post(page, '/api/admin/catalog/sources', { type: 'manual', name: 'Stage3 source', content: nodeLine })
  const catalog = await page.evaluate(async () => (await fetch('/api/admin/catalog', { credentials: 'same-origin' })).json())
  const nodeId = catalog.nodes[0].id as string
  const { plan } = await post(page, '/api/admin/plan-definitions', {
    name: 'Stage3 plan', durationSeconds: null,
  })
  await post(page, `/api/admin/plan-definitions/${plan.id}/nodes`, { includedNodeIds: [nodeId] }, 'PUT')
  await post(page, `/api/admin/users/${userId}/plans`, { planId: plan.id, durationMode: 'permanent' })
  return userId
}

async function openUserSession(browser: import('@playwright/test').Browser, baseURL: string | undefined, username: string, viewport: { width: number; height: number }) {
  const userPage = await browser.newPage({ baseURL, viewport })
  await login(userPage, username, userPassword)
  await expect(userPage).toHaveURL(/\/home$/)
  return userPage
}

const dock = (page: Page) => page.getByRole('navigation', { name: '快捷导航', exact: true })

test.describe.serial('stage 3 user-side wiring', () => {
  test('keeps the nodes dock, home shortcut, page and API available', async ({ page, browser, baseURL }) => {
    test.setTimeout(180_000)
    await signInAdmin(page, baseURL!)
    await provisionUser(page, browser, baseURL!, 'stage3-nodes-user')

    const userPage = await openUserSession(browser, baseURL, 'stage3-nodes-user', { width: 390, height: 844 })
    try {
      await expect(dock(userPage).getByRole('link')).toHaveText(['首页', '订阅', '节点', '我的'])
      await expect(userPage.getByRole('region', { name: '快捷入口' }).getByRole('link', { name: '节点', exact: true })).toBeVisible()

      const shortcuts = await userPage.evaluate(async () =>
        (await (await fetch('/api/me/home-shortcuts')).json()).items as Array<{ target: string }>)
      expect(shortcuts.some(item => item.target === 'nodes')).toBe(true)
      const effective = await (await userPage.request.get('/api/user/settings')).json()
      expect(effective.nodes).toEqual({ defaultView: 'all' })

      await userPage.goto('/nodes')
      expect((await userPage.request.get('/api/user/nodes')).status()).toBe(200)
      await expect(userPage.getByRole('heading', { name: '我的节点' })).toBeVisible()
      await expect(userPage.getByText('UserNode')).toBeVisible()
      await expect(dock(userPage).getByRole('link')).toHaveText(['首页', '订阅', '节点', '我的'])
    } finally {
      await userPage.close()
    }
  })

  test('shows both aggregate and per-plan subscription links', async ({ page, browser, baseURL }) => {
    test.setTimeout(180_000)
    await signInAdmin(page, baseURL!)
    await page.goto('/system/user-settings')
    await expect(page.locator('#user-settings-mine').getByRole('heading', { name: '个人中心', exact: true })).toBeVisible()
    for (const key of ['page_enabled', 'show_per_plan', 'show_aggregate']) {
      await expect(page.locator(`[data-setting-key="user_settings.subscriptions.${key}"]`)).toHaveCount(0)
    }
    await provisionUser(page, browser, baseURL!, 'stage3-subs-user')

    const userPage = await browser.newPage({ baseURL, viewport: { width: 1440, height: 900 } })
    await login(userPage, 'stage3-subs-user', userPassword)
    try {
      await userPage.goto('/subscriptions')
      await expect(userPage.getByRole('heading', { name: '我的订阅' })).toBeVisible({ timeout: 15_000 })
      // Defaults: both the aggregate link and per-plan links are shown.
      await expect(userPage.getByRole('heading', { name: '我的套餐' })).toBeVisible()
      await expect(userPage.getByRole('region', { name: '聚合订阅' })).toBeVisible()
      await expect(userPage.getByRole('button', { name: '复制聚合链接' })).toHaveCount(1)
      expect(await userPage.getByRole('button', { name: '复制单独链接' }).count()).toBeGreaterThan(0)

    } finally {
      await userPage.close()
    }
  })

  test('applies the nodes default view and allows users to switch views', async ({ page, browser, baseURL }) => {
    test.setTimeout(180_000)
    await signInAdmin(page, baseURL!)
    const headers = { origin: new URL(baseURL!).origin }
    await provisionUser(page, browser, baseURL!, 'stage3-view-user')

    const userPage = await browser.newPage({ baseURL, viewport: { width: 1440, height: 900 } })
    await login(userPage, 'stage3-view-user', userPassword)
    try {
      await changeSettings(page, headers, {
        'user_settings.nodes.default_view': 'subscriptions',
      })
      await userPage.goto('/nodes')
      await expect(userPage.getByRole('heading', { name: '我的节点' })).toBeVisible()
      await expect(userPage.locator('.stage2-node-groups')).toBeVisible()
      await expect(userPage.getByRole('combobox', { name: '节点视图' })).toBeVisible()
      await userPage.getByRole('combobox', { name: '节点视图' }).click()
      await userPage.getByRole('option', { name: '全部节点' }).click()
      await expect(userPage.locator('.stage2-node-groups')).toHaveCount(0)
      await expect(userPage.getByText('UserNode')).toBeVisible()

      await changeSettings(page, headers, {
        'user_settings.nodes.default_view': 'all',
      })
    } finally {
      await userPage.close()
    }
  })

  test('saves the nodes section from the unified admin page', async ({ page, baseURL }) => {
    test.setTimeout(90_000)
    await signInAdmin(page, baseURL!)
    await page.goto('/system/user-settings')
    await expect(page.locator('#user-settings-mine').getByRole('heading', { name: '个人中心', exact: true })).toBeVisible()
    const nodesSection = page.locator('#user-settings-nodes')
    await expect(nodesSection.getByRole('heading', { name: '节点', level: 2 })).toBeVisible()
    for (const key of ['page_enabled', 'allow_view_switch']) {
      await expect(nodesSection.locator(`[data-setting-key="user_settings.nodes.${key}"]`)).toHaveCount(0)
    }
    const view = nodesSection.locator('[data-setting-key="user_settings.nodes.default_view"]').getByRole('combobox')
    await view.evaluate(el => el.scrollIntoView({ block: 'center' }))
    await view.click()
    await expect(page.getByRole('option', { name: '按订阅' })).toBeVisible()
    await view.press('ArrowDown')
    await view.press('Enter')
    await expect(page.getByText('已修改 1 项')).toBeVisible()
    await page.getByRole('button', { name: '保存更改' }).click()
    await expect(page.getByRole('status').filter({ hasText: '用户端设置已保存' })).toBeVisible()
    const saved = await readAdminSettings(page)
    expect(saved.fields['user_settings.nodes.default_view'].value).toBe('subscriptions')
  })
})
