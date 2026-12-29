import { seedRegisterVerification } from './verification-fixture'
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

const adminPassword = 'correct horse battery staple'
const userPassword = 'phase6 member password 123456'
// Every run creates its own member, source, group and plan. Re-running against
// a dev server whose state survived the previous run must not collide with the
// earlier rows, and assertions must never match an older identical name.
const suffix = randomUUID().slice(0, 8)
const username = `phase6-member-${suffix}`
const userEmail = `${username}@example.com`
const sourceName = `Phase 6 source ${suffix}`
const planName = `阶段六套餐 ${suffix}`

async function expectNoHorizontalOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
}

async function adminApi(page: Page, path: string, data?: unknown, method = 'POST') {
  const origin = new URL(page.url()).origin
  const response = await page.request.fetch(`/api/admin${path}`, {
    method, data, headers: { origin, 'content-type': 'application/json' },
  })
  expect(response.ok(), `${method} ${path} -> ${response.status()}`).toBe(true)
  return response.status() === 204 ? null : response.json()
}

async function expectCatalogOnD1(page: Page) {
  const { status } = await adminApi(page, '/system/status', undefined, 'GET') as {
    status: { modules: Array<{ module: string; backend: 'd1' | 'kv' }> }
  }
  expect(status.modules.find((module) => module.module === 'catalog')?.backend,
    'The browser test requires a test server with its D1 catalog ready').toBe('d1')
}

test.describe.serial('User plans and nodes', () => {
  let instanceId = ''
  let redeemCode = ''

  async function login(page: Page, username: string, password: string) {
    await page.goto('/login')
    await page.getByLabel('用户名', { exact: true }).fill(username)
    await page.getByLabel('密码', { exact: true }).fill(password)
    await page.getByRole('button', { name: '登录', exact: true }).click()
  }

  test('prepares an admin, a member, a plan and a redeem code', async ({ page }) => {
    await page.goto('/')
    const setup = page.getByRole('heading', { name: '初始化管理员' })
    const loginButton = page.getByRole('button', { name: '登录', exact: true })
    await expect(setup.or(loginButton)).toBeVisible()
    if (await setup.isVisible()) {
      await page.getByLabel('管理员用户名').fill('Admin')
      await page.getByLabel('管理员密码').fill(adminPassword)
      await page.getByLabel('初始化密钥').fill(process.env.BOOTSTRAP_SECRET!)
      await page.getByRole('button', { name: '创建', exact: true }).click()
      await expect(page).toHaveURL(/\/login$/)
    }
    await login(page, 'admin', adminPassword)
    await expect(page).toHaveURL(/\/dashboard$/)
    await expectCatalogOnD1(page)

    await adminApi(page, '/system/registration', { mode: 'invite' }, 'PUT')
    const { invitations: [invite] } = await adminApi(page, '/invitations', { type: 'batch', count: 1 }) as { invitations: Array<{ code: string }> }
    const origin = new URL(page.url()).origin
    const registered = await page.request.post('/api/register', {
      headers: { origin, 'content-type': 'application/json' },
      data: { username, password: userPassword, email: userEmail, inviteCode: invite.code, code: await seedRegisterVerification(userEmail) },
    })
    expect(registered.ok(), `register -> ${registered.status()} ${await registered.text()}`).toBe(true)
    // Registration signs the new member in, so restore the administrator
    // session before the admin-only setup calls.
    expect((await page.request.post('/api/login', {
      headers: { origin, 'content-type': 'application/json' },
      data: { username: 'admin', password: adminPassword },
    })).ok()).toBe(true)

    await adminApi(page, '/catalog/sources', {
      name: sourceName, type: 'manual',
      content: `ss://${btoa('aes-128-gcm:fixture')}@p6.example.com:8388#P6Node`,
    })
    const { nodes } = await adminApi(page, '/catalog', undefined, 'GET') as { nodes: Array<{ id: string }> }
    const { plan } = await adminApi(page, '/plan-definitions', {
      name: planName, description: '阶段六个人中心套餐',
      durationSeconds: 30 * 86400, enabled: true, remark: null,
    }) as { plan: { id: string } }
    await adminApi(page, `/plan-definitions/${plan.id}/nodes`, { includedNodeIds: [nodes[0].id] }, 'PUT')
    const generated = await adminApi(page, '/redeem-codes', {
      planId: plan.id, quantity: 1, maxUses: 1, perUserLimit: 1, durationMode: 'snapshot',
    }) as { codes: Array<{ code: string }> }
    redeemCode = generated.codes[0].code
    expect(redeemCode).toMatch(/^[A-Za-z0-9]{4}(?:-[A-Za-z0-9]{4}){2}$/u)
  })

  for (const theme of ['light', 'dark'] as const) {
    test('shows the empty plans page on mobile and desktop in ' + theme, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.emulateMedia({ colorScheme: theme })
      if (theme === 'dark') {
        await page.addInitScript(() => {
          localStorage.setItem('subpanel.theme', 'dark')
          localStorage.setItem('subpanel:layout:guest:theme', 'dark')
        })
      }
      await login(page, username, userPassword)
      await expect(page).toHaveURL(/\/me\/plans$/)
      const dock = page.getByRole('navigation', { name: '快捷导航' })
      await expect(dock.getByRole('link')).toHaveText(['我的套餐', '节点'])
      await expect(page.getByText('暂无套餐', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '兑换套餐', exact: true })).toHaveCount(1)
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await expectNoHorizontalOverflow(page)

      await dock.getByRole('link', { name: '节点' }).click()
      await expect(page).toHaveURL(/\/nodes$/)
      await expect(page.getByRole('heading', { name: '节点' })).toBeVisible()
      await page.getByRole('main').getByRole('link', { name: '我的套餐' }).click()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.reload()
      await expect(page.getByRole('navigation', { name: '主导航' }).getByRole('link')).toHaveText(['我的套餐', '节点'])
      await expectNoHorizontalOverflow(page)
    })
  }

  test('redeems and locates the same card from former detail and subscription links', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await login(page, username, userPassword)
    await expect(page).toHaveURL(/\/me\/plans$/)
    await page.getByRole('button', { name: '兑换套餐', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '兑换套餐' })
    await dialog.getByLabel('兑换码').fill(redeemCode)
    await dialog.getByRole('button', { name: '预览兑换', exact: true }).click()
    await dialog.getByRole('button', { name: '确认兑换', exact: true }).click()
    await expect(dialog.getByText('兑换成功')).toBeVisible()
    await dialog.getByRole('button', { name: '查看套餐', exact: true }).click()
    await expect(dialog).toBeHidden()

    const card = page.getByRole('article', { name: planName })
    await expect(card).toContainText('有效')
    await expect(card).toContainText('到期')
    await expect(card.getByRole('button', { name: '复制订阅链接' })).toBeVisible()
    await expect(card.getByRole('link')).toHaveCount(0)
    instanceId = new URL(page.url()).searchParams.get('subscription')!
    expect(instanceId).toBeTruthy()
    for (const path of ['/me/plans/' + instanceId, '/subscriptions?subscription=' + instanceId]) {
      await page.goto(path)
      await expect(page).toHaveURL('/me/plans?subscription=' + instanceId)
      await expect(card).toHaveClass(/is-focused/)
    }
    await card.getByRole('button', { name: '更多操作' }).click()
    await card.getByRole('button', { name: '下载客户端' }).click()
    await expect(page.getByRole('dialog', { name: '客户端下载' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL('/me/plans?subscription=' + instanceId)
    await expectNoHorizontalOverflow(page)
  })

  test('shows a failed redeem without losing the input or hiding the plan behind a filter', async ({ page }) => {
    await login(page, username, userPassword)
    await expect(page).toHaveURL(/\/me\/plans$/)
    await page.getByRole('button', { name: '兑换套餐', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '兑换套餐' })
    await dialog.getByLabel('兑换码').fill('ZZZZ-ZZZZ-ZZZZ')
    await dialog.getByRole('button', { name: '预览兑换', exact: true }).click()
    await expect(dialog.getByRole('alert')).toContainText('兑换码无效')
    await expect(dialog.getByLabel('兑换码')).toHaveValue('ZZZZ-ZZZZ-ZZZZ')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('article', { name: planName })).toBeVisible()
    await expect(page.getByRole('navigation', { name: '套餐筛选' })).toHaveCount(0)
  })

  test('lists nodes with API-backed search, region and missing latency on a phone in dark mode', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.addInitScript(() => {
      localStorage.setItem('subpanel.theme', 'dark')
      localStorage.setItem('subpanel:layout:guest:theme', 'dark')
    })
    await login(page, username, userPassword)
    await expect(page).toHaveURL('/me/plans')
    await page.getByRole('navigation', { name: '快捷导航' }).getByRole('link', { name: '节点' }).click()
    await expect(page.getByRole('heading', { name: '节点' })).toBeVisible()
    const table = page.getByRole('table')
    await expect(table.locator('thead th')).toHaveText(['节点', '地区', '协议', '状态', '延迟'])
    await expect(table.locator('tr').filter({ hasText: 'P6Node' }).locator('td[data-label="延迟"]')).toHaveText('—')
    await expect(page.getByLabel('按地区筛选')).toBeVisible()
    await page.getByRole('searchbox', { name: '搜索节点' }).fill('无匹配')
    await expect(page.getByText('没有匹配的节点')).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expectNoHorizontalOverflow(page)
  })
})
