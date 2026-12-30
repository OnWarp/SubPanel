import { expect, test, type Locator, type Page } from '@playwright/test'

const user = { id: 'stage4-reader', username: 'stage4-reader', role: 'user', enabled: true, email: null, avatarUrl: null }
const names = [
  'enterprise-edge-subscription-gateway.'.repeat(4) + 'example.test',
  '全球高速网络服务旗舰套餐'.repeat(12),
]
const packages = names.map((name, index) => ({
  instanceId: `instance-${index}`, planId: `plan-${index}`, name, status: 'active', bucket: 'active',
  startsAt: Date.UTC(2026, 0, 1), expiresAt: null, permanent: true, nodeCount: 2,
  nodeCount: 1, copyable: true, issued: false, subscriptionUrl: null,
}))
const subscriptions = packages.map(item => ({ id: item.instanceId, name: item.name }))
const nodes = ['东京', '新加坡', '法兰克福'].map((name, index) => ({
  id: `node-${index}`, name, protocol: 'ss', subscriptions: index === 1 ? subscriptions : [subscriptions[index / 2]],
}))

const identity = (page: Page) => page.getByRole('region', { name: '服务摘要' })
const overviewCard = (page: Page) => page.getByRole('region', { name: '套餐概览' })
const redeemButton = (page: Page) => identity(page).getByRole('button', { name: '兑换套餐', exact: true })

async function mockUserPages(page: Page, initialActive = 2) {
  const fixture = { user: { ...user }, active: initialActive, overviewReads: 0 }
  await page.route('**/api/**', route => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    const current = fixture.user
    const active = fixture.active
    const nodeCount = active ? nodes.length : 0
    const plans = {
      total: active, active, expired: 0, pending: 0, disabled: 0,
      accessStatus: active ? 'active' : 'none', validUntil: null, hasPermanentActivePlan: active > 0,
    }
    switch (pathname) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user: current } })
      case '/api/account/profile': return route.fulfill({ json: {
        user: current, canChangeUsername: true, avatar: { url: null },
      } })
      case '/api/me/overview':
        fixture.overviewReads++
        return route.fulfill({ json: { user: current, plans, nodeCount, serverTime: '2026-01-01T00:00:00.000Z' } })
      case '/api/me/home-shortcuts': return route.fulfill({ json: { items: [] } })
      case '/api/notices': return route.fulfill({ json: { notices: [] } })
      case '/api/user/navigation': return route.fulfill({ json: { items: ['home', 'subscriptions', 'nodes', 'me'] } })
      case '/api/apps': return route.fulfill({ json: { downloadsEnabled: false, apps: [] } })
      case '/api/user/subscription/presentation': return route.fulfill({ json: {
        ownsInstances: true, importPlatforms: [], 
      } })
      case '/api/me/subscriptions': return route.fulfill({ json: {
        plans, packages: packages.slice(0, active), aggregate: {
          activeCount: active, nodeCount, copyable: active > 0, issued: false, domainConfigured: true,
          activationRequired: false, subscriptionUrl: active ? 'https://subscriptions.example.test/s/••••••••' : null,
        },
      } })
      case '/api/me/subscriptions/copy': return route.fulfill({ json: {
        subscriptionUrl: `https://subscriptions.example.test/fixture/${request.postDataJSON().instanceId}`,
      } })
      case '/api/user/subscription/node-browser': return route.fulfill({ json: {
        hasActiveSubscription: active > 0, nodes: active ? nodes : [], total: nodeCount,
        matched: nodeCount, protocols: ['ss'], groups: [], nextCursor: null,
      } })
      case '/api/me/plans/redeem/preview':
        if (request.postDataJSON().code === 'INVALID') {
          return route.fulfill({ status: 400, json: { error: { code: 'CODE_INVALID', message: 'Invalid fixture code' } } })
        }
        return route.fulfill({ json: { purpose: 'create', summary: { name: '测试套餐' }, candidates: [] } })
      case '/api/me/plans/redeem':
        fixture.active = 1
        return route.fulfill({ json: { purpose: 'create', instance: { ...packages[0], id: 'redeemed', name: '测试套餐' } } })
      default: return route.fulfill({ status: 404, json: {} })
    }
  })
  return fixture
}

async function expectInViewport(control: Locator, page: Page) {
  await expect(control).toBeVisible()
  await control.scrollIntoViewIfNeeded()
  const box = await control.boundingBox()
  expect(box).not.toBeNull()
  const { width, height } = page.viewportSize()!
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(width)
  expect(box!.y).toBeGreaterThanOrEqual(0)
  expect(box!.y + box!.height).toBeLessThanOrEqual(height)
}

for (const width of [390, 1440]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`captures the four user pages at ${width}px in ${theme} mode`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 })
      await page.emulateMedia({ colorScheme: theme })
      // Phase 6: the default theme is light; seed an explicit dark
      // preference so this test keeps asserting the dark rendering.
      if (theme === 'dark') {
        await page.addInitScript(() => {
          localStorage.setItem('subpanel.theme', 'dark')
          localStorage.setItem('subpanel:layout:guest:theme', 'dark')
        })
      }
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      await mockUserPages(page)
      const snapshot = async (slug: string) => {
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        await page.screenshot({ path: `development/screenshots/stage4/${slug}-${width}-${theme}-after.png`, fullPage: true, animations: 'disabled' })
      }

      await page.goto('/home')
      await expect(identity(page).getByRole('button', { name: /有效订阅.*2/ })).toBeVisible()
      await expect(identity(page).getByRole('button', { name: /可用节点.*3/ })).toBeVisible()
      await expect(redeemButton(page)).toHaveCount(0)
      await snapshot('home')

      await page.goto('/nodes')
      await expect(page.getByText('东京', { exact: true })).toBeVisible()
      await snapshot('nodes')

      await page.goto('/me')
      await expect(overviewCard(page)).toContainText('2 个有效')
      await expect(overviewCard(page)).toContainText('3 个可用节点')
      await expect(overviewCard(page).getByRole('link', { name: '去兑换套餐' })).toHaveCount(0)
      const directory = page.getByRole('navigation', { name: '常用功能' })
      if (width === 390) {
        // 移动端目录隐藏底栏已有的入口：订阅在底栏里，所以不在目录里，改走底栏进订阅页。
        await expect(directory.getByRole('link', { name: '订阅', exact: true })).toHaveCount(0)
      } else {
        const entry = directory.getByRole('link', { name: '订阅', exact: true })
        await expect(entry).toHaveAttribute('href', '/subscriptions')
      }
      await expect(page.getByRole('button', { name: '改名' })).toBeVisible()
      await snapshot('me')
      if (width === 390) {
        await page.locator('nav.nav-dock').getByRole('link', { name: '订阅', exact: true }).click()
      } else {
        await directory.getByRole('link', { name: '订阅', exact: true }).click()
      }
      await expect(page).toHaveURL(/\/subscriptions$/)
      const rows = page.getByRole('region', { name: '我的套餐' }).getByRole('listitem')
      await expect(rows).toHaveCount(2)
      for (const name of names) await expect(rows.filter({ hasText: name })).toBeVisible()
      await snapshot('subscriptions')

      for (const [index, name] of names.entries()) {
        const row = rows.filter({ hasText: name })
        const copy = row.getByRole('button', { name: '复制单独链接' })
        await expectInViewport(copy, page)
        await copy.click()
        await expect(page.locator('.sp-toast-message').last()).toContainText('链接已复制')
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
          .toBe(`https://subscriptions.example.test/fixture/instance-${index}`)
        await row.getByText('订阅详情', { exact: true }).click()
        const view = row.getByRole('link', { name: '查看套餐' })
        await expectInViewport(view, page)
        await expect(view).toHaveAttribute('href', `/me/plans/instance-${index}`)
        await expect.poll(() => page.evaluate(() => document.scrollingElement!.scrollWidth <= innerWidth)).toBe(true)
        await view.click()
        await expect(page).toHaveURL(new RegExp(`/me/plans/instance-${index}$`))
        await page.goBack()
      }
    })
  }
}

test('opens redemption by keyboard, restores focus, and announces failure and success', async ({ page }) => {
  const fixture = await mockUserPages(page, 0)
  await page.goto('/home')
  const navigations: string[] = []
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) navigations.push(frame.url())
  })
  const trigger = redeemButton(page)
  await expect(trigger).toBeVisible()
  for (let index = 0; index < 40 && !(await trigger.evaluate(button => button === document.activeElement)); index++) {
    await page.keyboard.press('Tab')
  }
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: '兑换套餐' })
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Enter')

  await dialog.getByLabel('兑换码').fill('INVALID')
  await dialog.getByRole('button', { name: '预览兑换' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('兑换码无效或不可用')
  await dialog.getByLabel('兑换码').fill('VALID')
  await dialog.getByRole('button', { name: '预览兑换' }).click()
  const readsBeforeRedemption = fixture.overviewReads
  await dialog.getByRole('button', { name: '确认兑换' }).click()
  await expect(dialog.locator('.sp-toast-message').getByText('兑换成功', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: '完成' }).click()
  await expect(dialog).toBeHidden()
  await expect(identity(page).getByRole('button', { name: /有效订阅.*1/ })).toBeVisible()
  expect(fixture.overviewReads).toBeGreaterThan(readsBeforeRedemption)
  await expect(trigger).toHaveCount(0)
  expect(navigations).toEqual([])
})

test('refetches the overview when the session account changes on the mounted personal center', async ({ page }) => {
  const fixture = await mockUserPages(page)
  await page.goto('/me')
  await expect(overviewCard(page)).toContainText('2 个有效')
  const readsBeforeSwitch = fixture.overviewReads
  fixture.user = { ...user, id: 'stage4-second-reader', username: 'stage4-second-reader' }
  fixture.active = 0
  // Saving the username calls SessionProvider.refresh without unmounting the router.
  await page.getByRole('button', { name: '改名' }).click()
  const editor = page.getByRole('dialog', { name: '编辑用户名' })
  await editor.getByLabel('用户名').fill(fixture.user.username)
  await editor.getByRole('button', { name: '保存' }).click()
  const redeemLink = overviewCard(page).getByRole('link', { name: '去兑换套餐' })
  await expect(redeemLink).toHaveAttribute('href', '/subscriptions')
  await expect(overviewCard(page)).toContainText('0 个可用节点')
  await expect(overviewCard(page)).not.toContainText('2 个有效')
  expect(fixture.overviewReads).toBeGreaterThan(readsBeforeSwitch)
  await redeemLink.click()
  await expect(page).toHaveURL(/\/subscriptions$/)
})
