import { mkdir } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { seedRegisterVerification } from './verification-fixture'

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
    test.setTimeout(180_000)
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
    const redeemed = await post(page, '/api/register', {
      username: 'unified-browser-user',
      password: userPassword,
      email: 'unified-browser-user@example.com',
      code: await seedRegisterVerification('unified-browser-user@example.com'),
      inviteCode,
    })
    const userId = String(redeemed.user.id)
    await post(page, '/api/login', { username: 'admin', password: adminPassword })

    const sourceResult = await post(page, '/api/admin/catalog/sources', {
      type: 'manual',
      name: 'User source',
      content: nodeLine,
    })
    const catalog = await page.evaluate(async () => (await fetch('/api/admin/catalog', { credentials: 'same-origin' })).json())
    const nodeId = String(catalog.nodes[0].id)

    const { plan } = await post(page, '/api/admin/plan-definitions', {
      name: 'Unified browser authorization', durationSeconds: null,
    })
    await post(page, `/api/admin/plan-definitions/${plan.id}/nodes`, { includedNodeIds: [nodeId] }, 'PUT')
    await post(page, `/api/admin/users/${userId}/plans`, {
      planId: plan.id, durationMode: 'permanent', idempotencyKey: crypto.randomUUID(),
    })

    await post(page, '/api/admin/notices', {
      title: '订阅服务公告', body: '可在订阅页复制聚合订阅链接', sortOrder: 0, visible: true,
    })

    await page.locator('.sidebar .admin-account summary').click()
    await page.getByRole('navigation', { name: '管理员账号菜单' }).getByRole('button', { name: '退出登录' }).click()
    await expect(page).toHaveURL(/\/login$/)
    await login(page, 'unified-browser-user', userPassword)
    await expect(page).toHaveURL(/\/home$/)

    const screenshots = 'screenshots/home-fix'
    await mkdir(screenshots, { recursive: true })
    const desktop = page.viewportSize()!
    const identity = page.getByRole('region', { name: '服务摘要' })
    await page.addInitScript(() => {
      localStorage.setItem('subpanel.theme', 'system')
    })
    for (const { device, viewport } of [
      { device: 'desktop', viewport: desktop },
      { device: 'mobile', viewport: { width: 390, height: 844 } },
    ]) {
      for (const theme of ['light', 'dark'] as const) {
        await test.step(`首页 ${device} ${theme}`, async () => {
          await page.setViewportSize(viewport)
          await page.emulateMedia({ colorScheme: theme })
          expect((await page.goto('/'))?.status()).toBe(200)
          await expect(page).toHaveURL(/\/home$/)
          await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
          await expect(page.getByRole('link', { name: '订阅服务公告' })).toBeVisible()
          await expect(identity.getByRole('button', { name: /有效订阅.*1/ })).toBeVisible()
          await expect(identity.getByRole('button', { name: /可用节点.*1/ })).toBeVisible()
          await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
          await page.screenshot({ path: `${screenshots}/${device}-${theme}.png` })
        })
      }
    }
    await page.setViewportSize(desktop)
    await page.emulateMedia({ colorScheme: 'light' })
    await page.getByRole('link', { name: '订阅服务公告' }).click()
    await expect(page).toHaveURL(/\/notices\?notice=\d+$/)
    await expect(page.getByRole('heading', { name: '订阅服务公告' })).toBeVisible()

    const noticesPath = '**/api/notices'
    await page.route(noticesPath, route => route.fulfill({ json: { notices: [] } }))
    const [, homeResponse] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/notices' && response.ok()),
      page.goto('/home'),
    ])
    expect(homeResponse?.status()).toBe(200)
    await expect(identity).toBeVisible()
    await expect(page.getByRole('region', { name: '公告', exact: true })).toHaveCount(0)
    await page.unroute(noticesPath)

    await page.getByRole('link', { name: '订阅', exact: true }).click()
    await expect(page).toHaveURL(/\/subscriptions$/)
    await expect(page.getByRole('heading', { name: '我的订阅' })).toBeVisible()
    await expect(page.getByRole('link', { name: '订阅', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('link', { name: '用户管理' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: '我的', exact: true })).toBeVisible()
    const link = page.getByRole('region', { name: '聚合订阅' }).locator('.del-link-text')
    await expect(link).toHaveText(/\/s\/••••••••$/u)
    await page.getByRole('button', { name: '复制聚合链接', exact: true }).click()
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
    await expect.poll(clipboard).toMatch(/\/s\/[A-Za-z0-9_-]{43}$/u)
    const originalLink = await clipboard()
    const download = (url: string) => page.request.get(`${new URL(url).pathname}/mihomo`)
    expect((await download(originalLink)).status()).toBe(200)
    // 聚合订阅下发文件名 = 品牌名.用户名。
    expect((await download(originalLink)).headers()['content-disposition'])
      .toBe(`attachment; filename="SubPanel.unified-browser-user"; filename*=UTF-8''SubPanel.unified-browser-user`)
    await page.getByRole('region', { name: '聚合订阅' }).getByRole('button', { name: '导入客户端' }).click()
    await expect(page.getByRole('link', { name: 'Mihomo', exact: true })).toHaveAttribute('href', /^clash:\/\/install-config\?url=/)
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: '重置链接', exact: true }).click()
    const resetDialog = page.getByRole('dialog', { name: '重置订阅链接' })
    await resetDialog.dispatchEvent('pointerdown')
    await expect(resetDialog).toBeVisible()
    await resetDialog.getByRole('button', { name: '重置', exact: true }).click()
    await expect(resetDialog).toBeHidden()
    await expect(link).toBeVisible()
    await page.getByRole('button', { name: '复制聚合链接', exact: true }).click()
    await expect.poll(clipboard).not.toBe(originalLink)
    const rotated = await clipboard()
    expect((await download(originalLink)).status()).toBe(404)
    expect((await download(rotated)).status()).toBe(200)

    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await expect(page.getByRole('heading', { name: '我的订阅' })).toBeVisible()
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

    const packages = page.locator('.upd-sub-package')
    await expect(packages).toHaveCount(1)
    await expect(packages.locator('.del-link-text')).toHaveText(/\/s\/••••••••$/u)
    await expect(page.getByRole('navigation', { name: '分页' })).toHaveCount(0)

    await page.route('**/api/me/subscriptions?view=account', async route => {
      const response = await route.fetch()
      const summary = await response.json()
      const [example] = summary.packages
      await route.fulfill({
        response,
        json: {
          ...summary,
          packages: Array.from({ length: 23 }, (_, index) => ({
            ...example,
            instanceId: `pagination-${index + 1}`,
            name: `分页测试套餐 ${index + 1}`,
            expiresAt: index + 1,
          })),
        },
      })
    })

    const pagination = page.getByRole('navigation', { name: '分页' })
    const focused = packages.filter({ hasText: '分页测试套餐 21' })
    await page.goto('/subscriptions?subscription=pagination-21')
    await expect(packages).toHaveCount(3)
    await expect(focused).toHaveClass(/is-focused/)
    await expect(pagination.getByRole('button', { name: '下一页' })).toBeDisabled()
    await pagination.getByRole('button', { name: '上一页' }).click()
    await expect(packages).toHaveCount(20)
    await expect(focused).toHaveCount(0)
    await expect(pagination.getByRole('button', { name: '上一页' })).toBeDisabled()
    await pagination.getByRole('button', { name: '下一页' }).click()
    await expect(focused).toHaveClass(/is-focused/)
    await pagination.getByRole('button', { name: '1', exact: true }).click()
    await expect(packages).toHaveCount(20)
    await expect(page).toHaveURL(/subscription=pagination-21$/)

    const packageSection = page.getByRole('region', { name: '我的套餐' })
    for (const [device, viewport] of [
      ['desktop', desktop],
      ['mobile', { width: 390, height: 844 }],
    ] as const) {
      for (const theme of ['light', 'dark'] as const) {
        await test.step(`套餐订阅 ${device} ${theme}`, async () => {
          await page.setViewportSize(viewport)
          await page.emulateMedia({ colorScheme: theme })
          await page.goto('/subscriptions?subscription=pagination-21')
          await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
          await expect(packages).toHaveCount(3)
          await expect(focused).toHaveClass(/is-focused/)
          await expect(pagination.getByRole('button', { name: '2', exact: true })).toHaveAttribute('aria-current', 'page')
          const layout = await packageSection.evaluate(section => {
            const bounds = section.getBoundingClientRect()
            const parent = section.parentElement!.getBoundingClientRect()
            return { width: bounds.width, parentWidth: parent.width, centerOffset: bounds.left - parent.left - (parent.width - bounds.width) / 2 }
          })
          expect(layout.width).toBe(device === 'desktop' ? 720 : layout.parentWidth)
          expect(Math.abs(layout.centerOffset)).toBeLessThan(1)
          await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
          await packageSection.scrollIntoViewIfNeeded()
          await page.screenshot({ path: `screenshots/subsc-720-pagination/${device}-${theme}.png` })
        })
      }
    }
  })
})
