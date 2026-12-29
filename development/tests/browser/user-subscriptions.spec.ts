import { randomUUID } from 'node:crypto'
import { seedRegisterVerification } from './verification-fixture'
import { expect, test, type Page } from '@playwright/test'

const adminPassword = 'correct horse battery staple'
const userPassword = 'alice user password 123456'
const nodeLine = `ss://${btoa('aes-128-gcm:password')}@user.example.com:8388#UserNode`

test.describe.serial('Ordinary user subscription workspace', () => {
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

  test('copies and imports the unified subscription, then rotates its public link', async ({ page, context, baseURL }) => {
    test.setTimeout(60_000)
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const bootstrap = await page.request.get('/api/bootstrap')
    expect(bootstrap.ok()).toBe(true)
    if (!(await bootstrap.json()).initialized) {
      const setup = await page.request.post('/api/setup', {
        headers: { origin: new URL(baseURL!).origin },
        data: { username: 'admin', password: adminPassword, setupSecret: process.env.BOOTSTRAP_SECRET },
      })
      expect(setup.status()).toBe(201)
    }
    await login(page, 'admin', adminPassword)
    await expect(page).toHaveURL(/\/dashboard$/)

    await post(page, '/api/admin/system/registration', { mode: 'invite' }, 'PUT')
    const inviteResult = await post(page, '/api/admin/invitations', { type: 'batch', count: 1 })
    const inviteCode = String(inviteResult.invitations[0].code)
    expect(inviteCode).toBeTruthy()
    const username = 'unified-browser-' + randomUUID().slice(0, 8)
    const email = username + '@example.com'
    const redeemed = await post(page, '/api/register', {
      username,
      password: userPassword,
      email,
      inviteCode,
      code: await seedRegisterVerification(email),
    })
    const userId = String(redeemed.user.id)
    await post(page, '/api/login', { username: 'admin', password: adminPassword })

    await post(page, '/api/admin/catalog/sources', {
      type: 'manual',
      name: 'Source ' + username,
      content: nodeLine,
    })
    const catalog = await page.evaluate(async () => (await fetch('/api/admin/catalog', { credentials: 'same-origin' })).json())
    const nodeId = String(catalog.nodes[0].id)

    const { plan } = await post(page, '/api/admin/plan-definitions', {
      name: 'Unified browser authorization ' + username, durationSeconds: null,
    })
    await post(page, `/api/admin/plan-definitions/${plan.id}/nodes`, { includedNodeIds: [nodeId] }, 'PUT')
    await post(page, `/api/admin/users/${userId}/plans`, {
      planId: plan.id, durationMode: 'permanent', idempotencyKey: crypto.randomUUID(),
    })

    await post(page, '/api/admin/notices', {
      title: '订阅服务公告', body: '可在我的套餐复制订阅链接', sortOrder: 0, visible: true,
    })

    await page.locator('.sidebar .admin-account summary').click()
    await page.getByRole('navigation', { name: '管理员账号菜单' }).getByRole('button', { name: '退出登录' }).click()
    await expect(page).toHaveURL(/\/login$/)
    await login(page, username, userPassword)
    await expect(page).toHaveURL('/me/plans')

    const desktop = page.viewportSize()!
    const main = page.getByRole('main')
    const card = main.getByRole('article', { name: 'Unified browser authorization ' + username })
    for (const viewport of [desktop, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport)
      await page.goto('/home')
      await expect(page).toHaveURL('/me/plans')
      await expect(page.getByRole('heading', { name: '我的套餐' })).toBeVisible()
      await expect(main.getByRole('complementary', { name: '最新公告' })).toContainText('订阅服务公告')
      await expect(card.getByRole('button', { name: '复制订阅链接' })).toBeVisible()
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    }

    const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
    await card.getByRole('button', { name: '复制订阅链接' }).click()
    await expect.poll(clipboard).toMatch(/\/s\/[A-Za-z0-9_-]{43}$/u)
    const packageLink = await clipboard()
    const download = (url: string) => page.request.get(new URL(url).pathname + '/mihomo')
    expect((await download(packageLink)).status()).toBe(200)

    const aggregate = main.getByRole('region', { name: '聚合订阅' })
    const aggregateAction = async (name: string) => {
      await aggregate.getByRole('button', { name: '更多操作' }).click()
      await aggregate.getByRole('button', { name, exact: true }).click()
    }
    await aggregateAction('复制订阅链接')
    await expect.poll(clipboard).not.toBe(packageLink)
    const originalLink = await clipboard()
    const exported = await download(originalLink)
    expect(exported.status()).toBe(200)
    expect(exported.headers()['content-disposition'])
      .toBe('attachment; filename="SubPanel.' + username + '"; filename*=UTF-8\'\'SubPanel.' + username)
    await card.getByRole('button', { name: '更多操作' }).click()
    await card.getByRole('button', { name: '导入客户端' }).click()
    await expect(page.getByRole('link', { name: 'Mihomo', exact: true })).toHaveAttribute('href', /^clash:\/\/install-config\?url=/)
    await page.keyboard.press('Escape')
    await expect(card.getByRole('button', { name: '更多操作' })).toBeFocused()

    await aggregateAction('重置订阅链接')
    const resetDialog = page.getByRole('dialog', { name: '重置订阅链接' })
    await resetDialog.dispatchEvent('pointerdown')
    await expect(resetDialog).toBeVisible()
    await resetDialog.getByRole('button', { name: '重置', exact: true }).click()
    await expect(resetDialog).toBeHidden()
    await aggregateAction('复制订阅链接')
    await expect.poll(clipboard).not.toBe(originalLink)
    expect((await download(originalLink)).status()).toBe(404)
    expect((await download(await clipboard())).status()).toBe(200)
    expect((await download(packageLink)).status()).toBe(200)

    const list = await (await page.request.get('/api/me/plans?limit=20&status=all')).json()
    const [example] = list.items
    await page.route(url => url.pathname === '/api/me/plans', route => {
      const second = new URL(route.request().url()).searchParams.has('cursor')
      const count = second ? 3 : 20
      return route.fulfill({ json: {
        ...list,
        summary: { ...list.summary, total: 23, active: 23 },
        items: Array.from({ length: count }, (_, index) => ({
          ...example, instanceId: 'pagination-' + (index + (second ? 21 : 1)),
          name: '分页测试套餐 ' + (index + (second ? 21 : 1)),
        })),
        nextCursor: second ? null : 'second',
      } })
    })
    await page.route('**/api/me/plans/pagination-21', route => route.fulfill({ json: {
      plan: { ...example, instanceId: 'pagination-21', name: '分页测试套餐 21' },
    } }))
    const pager = main.getByRole('navigation', { name: '套餐分页' })
    const focused = main.getByRole('article', { name: '分页测试套餐 21' })
    await page.goto('/subscriptions?subscription=pagination-21')
    await expect(page).toHaveURL('/me/plans?subscription=pagination-21')
    await expect(focused).toHaveClass(/is-focused/)
    await expect(pager.getByRole('button', { name: '上一页' })).toBeDisabled()
    await pager.getByRole('button', { name: '下一页' }).click()
    await expect(page).toHaveURL('/me/plans')
    await expect(main.getByRole('article')).toHaveCount(3)
    await expect(pager.getByRole('button', { name: '下一页' })).toBeDisabled()
    await pager.getByRole('button', { name: '上一页' }).click()
    await expect(main.getByRole('article')).toHaveCount(20)
  })
})
