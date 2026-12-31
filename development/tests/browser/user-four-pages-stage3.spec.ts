import { expect, test, type Page } from '@playwright/test'
import { defaultHomeShortcuts } from '../../../shared/home-shortcuts'

const user = { id: 'stage3-reader', username: 'reader', email: 'reader@example.test', role: 'user', enabled: true }
const tickets = { id: 'tickets', type: 'internal', enabled: true, target: 'tickets' }
const notices = [
  { id: 4, title: '优先公告', sortOrder: 0 },
  { id: 3, title: '最新公告'.repeat(36), sortOrder: 1 },
  { id: 2, title: '第二条公告', sortOrder: 1 },
  { id: 1, title: '旧公告', sortOrder: 1 },
]
const shortcuts = (page: Page) => page.getByRole('navigation', { name: '快捷入口' })
const identity = (page: Page) => page.getByRole('region', { name: '服务摘要' })
const announcement = (page: Page) => page.getByRole('region', { name: '公告' })
const dock = (page: Page) => page.locator('nav.nav-dock')

async function mockHome(page: Page, options: {
  failure?: 'overview' | 'notices'
  navigation?: { downloads: boolean; dockTickets: boolean }
} = {}) {
  const unexpectedSubscriptionRequests: string[] = []
  await page.route('**/api/**', route => {
    const { pathname } = new URL(route.request().url())
    switch (pathname) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user } })
      case '/api/me/overview': return options.failure === 'overview' ? route.fulfill({ status: 503, json: {} })
        : route.fulfill({ json: { user: { ...user, display_name: '测试昵称', avatarUrl: '/favicon.svg' }, plans: { active: 2 }, nodeCount: 3 } })
      case '/api/account/profile': return route.fulfill({ json: { user, avatar: { url: '/favicon.svg' }, session: null } })
      case '/api/notices': return options.failure === 'notices' ? route.fulfill({ status: 503, json: {} })
        : route.fulfill({ json: { notices, total: notices.length } })
      case '/api/me/subscriptions': return route.fulfill({ json: { packages: [
        { instanceId: 'instance-a', name: '套餐 A', activationStatus: 'pending', status: 'pending', expiresAt: null },
      ] } })
      case '/api/me/home-shortcuts': return route.fulfill({ json: { items: [
        ...defaultHomeShortcuts.filter(item => item.target !== 'downloads' || options.navigation?.downloads !== false),
        ...(options.navigation ? [tickets] : []),
      ] } })
      case '/api/user/navigation': return route.fulfill({ json: {
        items: ['home', 'subscriptions', ...(options.navigation?.dockTickets ? ['tickets'] : []), 'me'],
      } })
      case '/api/kb': return route.fulfill({ status: 403, json: {} })
      case '/api/apps': return route.fulfill({ json: { downloadsEnabled: options.navigation?.downloads !== false, apps: [] } })
      case '/api/tickets': return route.fulfill({ json: { tickets: [] } })
      case '/api/user/subscription':
      case '/api/me/subscriptions/copy':
        unexpectedSubscriptionRequests.push(pathname)
        return route.fulfill({ status: 500, json: {} })
      default: return route.fulfill({ status: 404, json: {} })
    }
  })
  return unexpectedSubscriptionRequests
}

test.use({ viewport: { width: 390, height: 844 } })

test('renders all four sections and links reminders and announcements to their destinations', async ({ page }) => {
  const forbidden = await mockHome(page)
  await page.goto('/home')
  await expect(identity(page).getByRole('link', { name: /有效订阅.*2/ })).toBeVisible()
  await expect(identity(page).getByRole('link', { name: /可用节点.*3/ })).toBeVisible()
  await expect(identity(page).locator('img')).toHaveCount(0)
  for (const value of ['测试昵称', user.username, user.email, user.id]) {
    await expect(page.getByText(value, { exact: true })).toHaveCount(0)
  }
  const accountMenu = page.getByTitle('用户中心')
  await expect(accountMenu).toHaveAccessibleName('用户中心')
  await expect(accountMenu.locator('img')).toHaveCount(1)
  const reminders = page.getByRole('region', { name: '需要处理的事' })
  await expect(reminders.getByText('待激活', { exact: true })).toBeVisible()
  const list = announcement(page).getByRole('list')
  await expect(list.getByRole('link')).toHaveText(notices.slice(0, 3).map(notice => notice.title))
  await expect(list.getByRole('link').nth(1)).toHaveCSS('-webkit-line-clamp', '2')
  await expect(announcement(page).getByRole('link', { name: '全部公告' })).toHaveAttribute('href', '/notices')
  await expect(shortcuts(page).getByRole('link')).toHaveText(['节点', '下载'])
  expect(forbidden).toEqual([])
  await reminders.getByRole('link', { name: '套餐 A' }).click()
  await expect(page).toHaveURL(/\/me\/plans\/instance-a$/)
  await page.goBack()
  await list.getByRole('link').first().click()
  await expect(page).toHaveURL(/\/notices\?notice=4$/)
})

for (const failure of ['overview', 'notices'] as const) {
  test(`isolates the ${failure} failure`, async ({ page }) => {
    await mockHome(page, { failure })
    await page.goto('/home')
    await expect(shortcuts(page).getByRole('link')).toHaveText(['节点', '下载'])
    if (failure === 'overview') {
      await expect(identity(page).getByRole('alert')).toHaveText('摘要加载失败，请刷新重试')
      await expect(identity(page).getByRole('button')).toHaveCount(0)
      await expect(announcement(page).getByRole('list').getByRole('link')).toHaveCount(3)
    } else {
      await expect(announcement(page).getByRole('alert')).toHaveText('公告加载失败，请刷新重试')
      await expect(identity(page).getByRole('link', { name: /可用节点.*3/ })).toBeVisible()
    }
  })
}

test('keeps ticket access independent of the mobile dock and hides downloads when disabled', async ({ page }) => {
  const navigation = { downloads: true, dockTickets: true }
  await mockHome(page, { navigation })
  await page.goto('/home')
  await expect(shortcuts(page).getByRole('link')).toHaveText(['节点', '下载', '工单'])
  await expect(dock(page).getByRole('link', { name: '工单' })).toBeVisible()
  navigation.downloads = false
  navigation.dockTickets = false
  await page.reload()
  await expect(shortcuts(page).getByRole('link')).toHaveText(['节点', '工单'])
  await expect(dock(page).getByRole('link', { name: '工单' })).toHaveCount(0)
  await dock(page).getByRole('link', { name: '我的' }).click()
  await page.getByRole('navigation', { name: '常用功能' }).getByRole('link', { name: '工单' }).click()
  await expect(page).toHaveURL(/\/tickets$/)
})
