import { seedRegisterVerification } from './verification-fixture'
// Run with npm run test:e2e -- platform-manage-e2e.spec.ts for a fresh local D1.
import { expect, test, type Page } from '@playwright/test'

const adminPassword = 'correct horse battery staple'
const userPassword = 'platform e2e user password'
const nodeLine = `ss://${btoa('aes-128-gcm:password')}@user.example.com:8388#UserNode`

async function login(page: Page, username: string, password: string) {
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill(username)
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录' }).click()
}

async function post(page: Page, path: string, data: Record<string, unknown>, method: 'POST' | 'PUT' = 'POST') {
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

async function centered(page: Page, dialog: ReturnType<Page['getByRole']>) {
  const box = await dialog.boundingBox()
  expect(box, 'dialog has a box').not.toBeNull()
  const viewport = page.viewportSize()
  expect(viewport, 'viewport is set').not.toBeNull()
  expect(Math.abs((box!.x + box!.width / 2) - viewport!.width / 2)).toBeLessThan(4)
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
}

test.describe.serial('Platform management end to end (real API, real local D1)', () => {
  test.beforeAll(async ({ request }) => {
    const setupSecret = process.env.BOOTSTRAP_SECRET
    if (!setupSecret) throw new Error('Set BOOTSTRAP_SECRET for the local fixture')
    const response = await request.post('/api/setup', {
      data: { username: 'admin', password: adminPassword, setupSecret },
      headers: { origin: new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:4173').origin },
    })
    if (response.status() !== 201) throw new Error(`setup returned ${response.status()} ${await response.text()}`)
  })

  let token = ''

  test('serves a new platform key in its renderer format, then 404s after rename and delete', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:4173').origin })
    await login(page, 'admin', adminPassword)
    await expect(page).toHaveURL(/\/dashboard$/)

    await post(page, '/api/admin/system/registration', { mode: 'invite' }, 'PUT')
    const inviteResult = await post(page, '/api/admin/invitations', { type: 'batch', count: 1 })
    const inviteCode = String(inviteResult.invitations[0].code)
    expect(inviteCode).toBeTruthy()
    const redeemed = await post(page, '/api/register', {
      username: 'platform-e2e-user',
      password: userPassword,
      email: 'platform-e2e-user@example.com',
      code: await seedRegisterVerification('platform-e2e-user@example.com'),
      inviteCode,
    })
    const userId = String(redeemed.user.id)
    await post(page, '/api/login', { username: 'admin', password: adminPassword })

    const sourceResult = await post(page, '/api/admin/catalog/sources', {
      type: 'manual',
      name: 'Platform e2e source',
      content: nodeLine,
    })
    const catalog = await page.evaluate(async () => (await fetch('/api/admin/catalog', { credentials: 'same-origin' })).json())
    const nodeId = String(catalog.nodes[0].id)
    const { plan } = await post(page, '/api/admin/plan-definitions', {
      name: 'Platform e2e authorization', durationSeconds: null,
    })
    await post(page, `/api/admin/plan-definitions/${plan.id}/nodes`, { includedNodeIds: [nodeId] }, 'PUT')
    await post(page, `/api/admin/users/${userId}/plans`, {
      planId: plan.id, durationMode: 'permanent', idempotencyKey: crypto.randomUUID(),
    })

    await page.locator('.sidebar .admin-account summary').click()
    await page.getByRole('navigation', { name: '管理员账号菜单' }).getByRole('button', { name: '退出登录' }).click()
    await expect(page).toHaveURL(/\/login$/)
    await login(page, 'platform-e2e-user', userPassword)
    await expect(page).toHaveURL(/\/home$/)
    await page.getByRole('link', { name: '订阅', exact: true }).click()
    await expect(page).toHaveURL(/\/subscriptions$/)
    await page.getByRole('button', { name: '复制聚合链接', exact: true }).click()
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
    await expect.poll(clipboard).toMatch(/\/s\/[A-Za-z0-9_-]{43}$/u)
    const link = await clipboard()
    token = link.split('/s/')[1]
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)

    await post(page, '/api/login', { username: 'admin', password: adminPassword })
    const origin = new URL(page.url()).origin
    const api = (path: string, method = 'GET', data?: unknown) =>
      page.request.fetch(path, {
        method,
        data: data === undefined ? undefined : data,
        headers: { origin, 'Content-Type': 'application/json' },
      })
    let expectedRevision: number
    const getPlatforms = async () => {
      const response = await api('/api/admin/system/subscription-platforms')
      expect(response.status()).toBe(200)
      const snapshot = await response.json() as { revision: number; platforms: Array<{ platform: string; displayName: string; enabled: boolean; sortOrder: number; renderer: string }> }
      expectedRevision = snapshot.revision
      return snapshot.platforms
    }
    const putPlatforms = async (platforms: unknown) => {
      const response = await api('/api/admin/system/subscription-platforms', 'PUT', { platforms, expectedRevision })
      expect(response.status(), await response.text()).toBe(200)
      return response
    }

    const seed = await getPlatforms()
    expect(seed).toHaveLength(13)
    expect(seed.find((entry) => entry.platform === 'auto')?.renderer).toBe('auto')

    await putPlatforms([
      ...seed,
      { platform: 'myapp', displayName: 'My App', enabled: true, sortOrder: 130, renderer: 'singbox' },
    ])
    const userView = await api('/api/account/subscription-platforms')
    expect(userView.status()).toBe(200)
    expect(((await userView.json()) as { platforms: Array<{ platform: string }> }).platforms
      .map((entry) => entry.platform)).toContain('myapp')

    const fetchLink = (client?: string) =>
      page.request.get(client === undefined ? `/s/${token}` : `/s/${token}/${client}`, { headers: { origin } })

    const myapp = await fetchLink('myapp')
    expect(myapp.status()).toBe(200)
    expect(myapp.headers()['x-subscription-client']).toBe('singbox')
    expect(myapp.headers()['content-type']).toContain('application/json')
    const singboxBody = JSON.parse(await myapp.text()) as { outbounds?: unknown }
    expect(Array.isArray(singboxBody.outbounds)).toBe(true)

    const mihomo = await fetchLink('mihomo')
    expect(mihomo.status()).toBe(200)
    expect(mihomo.headers()['x-subscription-client']).toBe('mihomo')
    expect(await mihomo.text()).toContain('proxies:')

    const bare = await fetchLink()
    expect(bare.status()).toBe(200)
    expect((await fetchLink('auto')).status()).toBe(404)

    const renamed = (await getPlatforms()).map((entry) =>
      entry.platform === 'myapp' ? { ...entry, platform: 'myapp2' } : entry)
    await putPlatforms(renamed)
    expect((await fetchLink('myapp')).status()).toBe(404)
    const renamedLink = await fetchLink('myapp2')
    expect(renamedLink.status()).toBe(200)
    expect(renamedLink.headers()['x-subscription-client']).toBe('singbox')

    await putPlatforms((await getPlatforms()).filter((entry) => entry.platform !== 'myapp2'))
    expect((await fetchLink('myapp2')).status()).toBe(404)
    expect((await getPlatforms()).map((entry) => entry.platform)).not.toContain('myapp2')
  })

  test('adds, edits and deletes a platform from the system page', async ({ page }) => {
    await login(page, 'admin', adminPassword)
    await expect(page).toHaveURL(/\/dashboard$/)
    await page.goto('/system/distribution')
    const list = page.locator('.dom-platform-list')
    await expect(list.locator('.dom-platform-row')).toHaveCount(13)

    await page.getByRole('region', { name: '订阅平台展示', exact: true })
      .getByRole('button', { name: '添加', exact: true }).click()
    const addDialog = page.getByRole('dialog', { name: '添加平台' })
    await expect(addDialog).toBeVisible()
    await addDialog.getByLabel('平台键').fill('myapp-ui')
    await addDialog.getByLabel('显示名').fill('My App UI')
    await addDialog.getByLabel('渲染器').click()
    await page.getByRole('option', { name: 'sing-box', exact: true }).click()
    await addDialog.getByRole('button', { name: '添加', exact: true }).click()
    await expect(addDialog).toBeHidden()
    await expect(list.locator('.dom-platform-row')).toHaveCount(14)
    await expect(list.locator('.dom-platform-row', { hasText: 'My App UI' })).toHaveCount(1)
    await expect(list.locator('.dom-platform-row', { hasText: 'My App UI' }).locator('.dom-platform-renderer')).toHaveText('sing-box')

    await page.getByRole('button', { name: 'My App UI 更多操作' }).click()
    await page.getByRole('button', { name: '编辑', exact: true }).click()
    const editDialog = page.getByRole('dialog', { name: '编辑平台' })
    await expect(editDialog.getByLabel('平台键')).toHaveValue('myapp-ui')
    await editDialog.getByLabel('显示名').fill('My App UI 2')
    await editDialog.getByRole('button', { name: '保存', exact: true }).click()
    await expect(editDialog).toBeHidden()
    await expect(list.locator('.dom-platform-row', { hasText: 'My App UI 2' })).toHaveCount(1)

    await page.getByRole('button', { name: 'My App UI 2 更多操作' }).click()
    await page.getByRole('button', { name: '删除', exact: true }).click()
    const confirm = page.getByRole('dialog', { name: '删除平台' })
    await expect(confirm).toContainText('My App UI 2')
    await confirm.getByRole('button', { name: '删除', exact: true }).click()
    await expect(confirm).toBeHidden()
    await expect(list.locator('.dom-platform-row')).toHaveCount(13)

    await page.reload()
    await expect(page.locator('.dom-platform-list .dom-platform-row')).toHaveCount(13)
    await expect(page.getByText('myapp-ui')).toHaveCount(0)
  })

  test('centers the domain add and detail dialogs on desktop and 390px', async ({ page }) => {
    await login(page, 'admin', adminPassword)
    await expect(page).toHaveURL(/\/dashboard$/)
    await page.goto('/system/distribution')
    const panel = page.locator('.sys-domain-panel[aria-label="订阅域名"]')
    const addDomain = panel.getByRole('button', { name: '添加', exact: true })
    await expect(panel.getByText('sub.warp.dpdns.org')).toBeVisible()
    await expect(panel.locator('.ops-footer')).toHaveText('共 1 个域名')

    await addDomain.click()
    const addDialog = page.getByRole('dialog', { name: '添加域名' })
    await expect(addDialog).toBeVisible()
    await centered(page, addDialog)
    await addDialog.getByLabel('域名', { exact: true }).fill('e2e-verify.example.com')
    await addDialog.getByRole('button', { name: '添加', exact: true }).click()
    await expect(addDialog).toBeHidden()

    const detail = page.getByRole('dialog', { name: 'e2e-verify.example.com' })
    const closeDetail = detail.getByRole('button', { name: '关闭', exact: true })
    await expect(detail).toBeVisible()
    await centered(page, detail)
    await closeDetail.click()
    await expect(detail).toBeHidden()

    await page.getByRole('button', { name: 'e2e-verify.example.com 更多操作' }).click()
    await page.getByRole('button', { name: '查看详情', exact: true }).click()
    await expect(detail).toBeVisible()
    await centered(page, detail)
    await closeDetail.click()

    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await expect(panel.getByText('e2e-verify.example.com')).toBeVisible()
    await page.getByRole('button', { name: 'e2e-verify.example.com 更多操作' }).click()
    await page.getByRole('button', { name: '查看详情', exact: true }).click()
    await expect(detail).toBeVisible()
    await centered(page, detail)
    await closeDetail.click()

    await addDomain.click()
    await expect(addDialog).toBeVisible()
    await centered(page, addDialog)
    await page.keyboard.press('Escape')
    await expect(addDialog).toBeHidden()
  })
})
