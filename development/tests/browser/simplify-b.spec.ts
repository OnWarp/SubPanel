import { expect, test } from '@playwright/test'

for (const width of [390, 1280]) test('套餐、用户和兑换码同页入口 ' + width, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 })
  const user = { id: 'member', username: '本地用户', role: 'user', enabled: true, subscriptionCount: 1 }
  const plan = { id: 'basic', name: '基础套餐', status: 'enabled', nodeCount: 57, priceMinor: 900,
    version: 3, duration_seconds: 604800, userCount: 1, instanceCount: 1 }
  const slot = { id: 'slot', userId: user.id, userLabel: user.username, region: '东京', status: 'active',
    templateId: 'source', usedBytes: 2 ** 30, trafficQuotaBytes: 2 ** 31, deviceLimit: 2, costCents: 30,
    expiresAt: '2027-02-01T00:00:00Z' }
  const responses: Record<string, unknown> = {
    '/api/account/profile': { avatar: { url: null }, username: 'admin' },
    '/api/bootstrap': { initialized: true, user: { id: 'admin', username: 'admin', role: 'admin', enabled: true } },
    '/api/public/site': { siteName: 'SubPanel', defaultLocale: 'zh-CN', accentColor: '' },
    '/api/admin/users': { users: [user], total: 1 },
    '/api/admin/users/member': { user },
    '/api/admin/users/member/permissions': { permissions: [] },
    '/api/admin/users/member/subscription/summary': { logs: [] },
    '/api/admin/users/member/plans': { aggregate: { issued: true, nodeCount: 57 }, instances: [], total: 0 },
    '/api/admin/providers/slots': { slots: [slot, { ...slot, userId: 'other', id: 'other', userLabel: '其他用户' }] },
    '/api/admin/providers/templates': { templates: [{ id: 'source', name: '亚洲', candidateRegions: ['东京', '首尔'] }] },
    '/api/admin/provider-accounts': { accounts: [] },
    '/api/admin/plan-definitions': { plans: [plan], total: 1 },
    '/api/admin/plan-definitions/basic/nodes': { members: [], sourceRules: [], outboundRename: null },
    '/api/admin/catalog': { sources: [], nodes: [] },
    '/api/admin/redeem-codes': { codes: [], total: 0 },
  }
  const writes: string[] = []
  await page.route('**/api/**', route => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (req.method() !== 'GET') writes.push(path)
    return route.fulfill({ json: responses[path] ?? {} })
  })
  await page.goto('/plans')
  await page.getByRole('link', { name: plan.name }).click()
  await expect(page).toHaveURL(/\/admin\/plans$/)
  const editor = page.getByRole('dialog', { name: '编辑套餐' })
  await expect(editor.getByText('预估成本 — · 毛利 —')).toBeVisible()
  await expect(editor.getByRole('button', { name: '选节点' })).toHaveCount(0)
  await editor.locator('summary').filter({ hasText: '静态节点' }).click()
  await expect(editor.getByRole('button', { name: '选节点' })).toBeVisible()
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await page.goto('/users')
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('发放套餐')
  const grant = page.getByRole('dialog', { name: '分配套餐' })
  await expect(grant.getByLabel('搜索用户')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(grant).toBeHidden()
  await page.getByRole('link', { name: user.username }).click()
  await expect(page).toHaveURL(/\/admin\/users$/)
  await expect(page.getByText('节点 57')).toBeVisible()
  await expect(page.getByText('其他用户')).toHaveCount(0)
  await expect(page.getByText(/已用 1.00 GiB/)).toBeVisible()
  await expect(page.getByText(/到期 2027/)).toBeVisible()
  await click('槽位操作')
  await click('换地区')
  await expect(page.getByRole('combobox', { name: '目标地区' })).toHaveText('首尔')
  await click('取消')
  await click('返回用户列表')
  await page.getByRole('navigation', { name: '用户管理导航', exact: true }).getByRole('link', { name: '兑换码' }).click()
  await expect(page.getByRole('button', { name: '生成' })).toBeVisible()
  await page.getByRole('link', { name: '返回用户' }).click()
  await expect(page).toHaveURL(/\/admin\/users$/)
  expect(writes).toEqual([])
})
