import { expect, test } from '@playwright/test'
import type { AdminOverview } from '../../../shared/admin-overview'

const collectedAt = '2026-12-01T10:00:00.000Z'

test('admin overview retries partial failures and drills down by expiring plan instances', async ({ page }) => {
  await page.route('**/api/**', route => route.fulfill({ status: 404, json: {} }))
  await page.route('**/api/bootstrap', route => route.fulfill({
    json: { initialized: true, user: { id: 'usr_1', username: 'admin', role: 'admin', enabled: true } },
  }))
  const overview: AdminOverview = {
    availability: 'available', generatedAt: collectedAt,
    metrics: { availability: 'available', collectedAt, enabledNodes: 0, enabledSources: 0, enabledUsers: 2, expiringPlans: 3 },
    nodeRefresh: { availability: 'available', collectedAt, data: { current: null, lastAttempt: null, lastCompleted: null, lastAllSucceededAt: null } },
    systemStatuses: [{ id: 'notifications', state: 'no_data', availability: 'no_data', collectedAt, notificationState: 'awaiting_delivery' }],
    attentionItems: { availability: 'partial', collectedAt, sourceFailures: null, expiringPlans: 0 },
    subscriptionAccess: { availability: 'no_data', collectedAt },
  }
  let releaseRefresh: () => void = () => {}
  const pendingRefresh = new Promise<void>(resolve => { releaseRefresh = resolve })
  let refresh = false
  await page.route('**/api/admin/distribution/exceptions', route => route.fulfill({ json: [] }))
  await page.route('**/api/admin/overview', async route => {
    if (!refresh) return route.fulfill({ json: overview })
    await pendingRefresh
    await route.fulfill({ json: { ...overview, attentionItems: { ...overview.attentionItems, expiringPlans: 3 } } })
  })
  await page.route('**/api/admin/users?*', route => {
    expect(new URL(route.request().url()).searchParams.get('expiry')).toBe('plans-24h')
    return route.fulfill({ json: {
      total: 2, page: 1, pageSize: 20,
      users: [2, 3].map(id => ({
        id: `usr_${id}`, username: `fixture-${id}`, role: 'user', enabled: true,
        expiringPlans: (id === 2 ? ['套餐一', '套餐二'] : ['套餐三']).map(name => ({
          id: name, name, expiresAt: Date.parse(collectedAt),
        })),
      })),
    } })
  })
  await page.goto('/dashboard')
  const attention = page.getByRole('region', { name: '待处理异常' })
  await expect(attention.getByText('部分异常数据暂不可用')).toBeVisible()
  await expect(attention.getByRole('link')).toHaveCount(0)
  await expect(page.getByRole('link', { name: '通知投递' })).toBeHidden()
  const more = page.getByRole('button', { name: '更多', exact: true })
  await more.click()
  const details = page.getByRole('dialog', { name: '更多', exact: true })
  await expect(details.getByRole('link', { name: '通知投递' })).toHaveAttribute('href', '/admin/notifications')
  await expect(details.getByText('已配置尚无投递', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(details).toBeHidden()
  refresh = true
  const reload = page.getByRole('button', { name: '刷新概览' })
  await reload.click()
  await expect(reload).toBeDisabled()
  releaseRefresh()
  await expect(attention.getByText('3 个套餐将在 24 小时内到期')).toBeVisible()
  await expect(attention.getByText('部分异常数据暂不可用')).toBeVisible()
  await attention.getByRole('link', { name: '查看', exact: true }).click()
  await expect(page).toHaveURL(/\/admin\/users\?expiry=plans-24h$/)
  const firstRow = page.getByRole('row', { name: /fixture-2/ })
  await expect(firstRow).toContainText('套餐一')
  await expect(firstRow).toContainText('套餐二')
  await expect(firstRow.locator('time')).toHaveCount(2)
  await expect(page.getByRole('row', { name: /fixture-3/ })).toContainText('套餐三')
})

test('registration retries config, focuses username conflicts and preserves form input', async ({ page }) => {
  await page.route('**/api/bootstrap', route => route.fulfill({ json: { initialized: true, user: null } }))
  let configReady = false
  await page.route('**/api/register/config', route => configReady
    ? route.fulfill({ json: { mode: 'invite' } })
    : route.fulfill({ status: 503 }))
  let serviceDown = false
  await page.route('**/api/register', route => route.fulfill({
    status: serviceDown ? 503 : 409,
    json: { error: serviceDown
      ? { code: 'REGISTRATION_UNAVAILABLE', message: '注册暂不可用' }
      : { code: 'USERNAME_TAKEN', message: 'Already in use' } },
  }))
  await page.goto('/register?inviteCode=fixture')
  const errorToast = page.locator('.sp-toast-error').getByRole('alert')
  await expect(errorToast.getByText('注册状态读取失败', { exact: true })).toBeVisible()
  configReady = true
  await page.getByRole('button', { name: '重新加载' }).click()
  const username = page.getByLabel('用户名')
  const password = page.getByLabel('密码', { exact: true })
  await username.fill('fixture')
  await page.getByLabel('邮箱').fill('fixture@example.com')
  await page.getByLabel('验证码', { exact: true }).fill('123456')
  await password.fill('fixture password')
  await page.getByLabel('确认密码', { exact: true }).fill('fixture password')
  const register = page.getByRole('button', { name: '注册', exact: true })
  await register.click()
  await expect(username).toBeFocused()
  await expect(username).toHaveAttribute('aria-invalid', 'true')
  serviceDown = true
  await register.click()
  await expect(errorToast.getByText('注册暂不可用', { exact: true })).toBeVisible()
  await expect(password).not.toHaveAttribute('aria-invalid', 'true')
  await expect(password).toHaveValue('fixture password')
  await expect(username).toHaveValue('fixture')
})

test('home notices retain cached titles during a failed request and clear after reconnect', async ({ page }) => {
  await page.route('**/api/**', route => route.fulfill({ status: 404, json: {} }))
  await page.route('**/api/bootstrap', route => route.fulfill({
    json: { initialized: true, user: { id: 'usr_2', username: 'fixture', role: 'user', enabled: true } },
  }))
  await page.route('**/api/me/overview', route => route.fulfill({ json: { plans: { active: 1 }, nodeCount: 0 } }))
  await page.route('**/api/me/subscriptions?view=account', route => route.fulfill({ json: { packages: [] } }))
  await page.route('**/api/me/home-shortcuts', route => route.fulfill({ json: { items: [] } }))
  let mode: 'offline' | 'populated' | 'empty' = 'offline'
  await page.route('**/api/notices', route => mode === 'offline' ? route.abort('internetdisconnected')
    : route.fulfill({ headers: { 'cache-control': 'no-store' }, json: { notices: mode === 'populated' ? [{ id: 1, title: '维护公告' }] : [] } }))
  await page.goto('/home')
  await expect(page.getByRole('link', { name: '全部公告' })).toHaveAttribute('href', '/notices')
  mode = 'populated'
  const online = () => page.evaluate(() => window.dispatchEvent(new Event('online')))
  await online()
  const notice = page.getByRole('link', { name: '维护公告' })
  await expect(notice).toBeVisible()
  mode = 'offline'
  const failedRequest = page.waitForEvent('requestfailed', request => request.url().endsWith('/api/notices'))
  await online()
  await failedRequest
  await expect(notice).toBeVisible()
  mode = 'empty'
  await online()
  await expect(notice).toHaveCount(0)
})
