import { expect, test, type Locator, type Page } from '@playwright/test'
import type { AdminOverview, RefreshJob } from '../../../shared/admin-overview'

// UI/UX 仓库优化线：改前/改后截图对照 spec。
// 运行方式：SHOT_SUFFIX=before node development/test-e2e.mjs ui-ux-repo-optimization.spec.ts
// 用户页用固定 mock 数据（复用 stage4 夹具），管理页用真实种子环境 + 管理员登录。
// 改动后同一命令把 SHOT_SUFFIX=after 再跑一次，两组图逐张比对。

const suffix = process.env.SHOT_SUFFIX || 'before'

const user = { id: 'uiux-reader', username: 'uiux-reader', role: 'user', enabled: true, email: null, avatarUrl: null }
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
      case '/api/me/plans/redeem/preview': return route.fulfill({ json: { purpose: 'create', summary: { name: '测试套餐' }, candidates: [] } })
      case '/api/me/plans/redeem': return route.fulfill({ json: { purpose: 'create', instance: { ...packages[0], id: 'redeemed', name: '测试套餐' } } })
      default: return route.fulfill({ status: 404, json: {} })
    }
  })
  return fixture
}

async function loginAsAdmin(page: Page, baseURL: string | undefined) {
  const headers = { origin: new URL(baseURL!).origin }
  const password = 'correct horse battery staple'
  const username = 'admin'
  const bootstrap = await page.request.get('/api/bootstrap')
  expect(bootstrap.ok()).toBe(true)
  if (!(await bootstrap.json()).initialized) {
    const setup = await page.request.post('/api/setup', {
      headers, data: { username, password, setupSecret: process.env.BOOTSTRAP_SECRET },
    })
    expect(setup.status()).toBe(201)
  }
  const login = await page.request.post('/api/login', { headers, data: { username, password } })
  expect(login.ok()).toBe(true)
}

for (const width of [390, 1440]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`captures user pages at ${width}px in ${theme} mode (${suffix})`, async ({ page, context }) => {
      test.setTimeout(90_000)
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
        await page.screenshot({ path: `development/screenshots/ui-ux-repo-optimization/${slug}-${width}-${theme}-${suffix}.png`, fullPage: true, animations: 'disabled' })
      }
      const identity = page.getByRole('region', { name: '服务摘要' })

      await page.goto('/home')
      await expect(identity.getByRole('button', { name: /有效订阅.*2/ })).toBeVisible()
      await expect(identity.getByRole('button', { name: /可用节点.*3/ })).toBeVisible()
      await snapshot('home')

      await page.goto('/subscriptions')
      await expect(page.getByText('全球高速网络服务旗舰套餐', { exact: false }).first()).toBeVisible()
      await snapshot('subscriptions')

      await page.goto('/nodes')
      await expect(page.getByText('东京', { exact: true })).toBeVisible()
      await snapshot('nodes')

      await page.goto('/me')
      await expect(page.getByRole('region', { name: '套餐概览' }).getByText('2 个有效')).toBeVisible()
      await snapshot('me')
    })

    test(`captures admin pages at ${width}px in ${theme} mode (${suffix})`, async ({ page, baseURL }) => {
      test.setTimeout(90_000)
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 })
      await page.emulateMedia({ colorScheme: theme })
      // Phase 6: the default theme is light; seed an explicit dark preference
      // so this test keeps asserting the dark rendering (the admin layout
      // JSON is seeded from subpanel.theme on first login).
      if (theme === 'dark') {
        await page.addInitScript(() => {
          localStorage.setItem('subpanel.theme', 'dark')
          localStorage.setItem('subpanel:layout:guest:theme', 'dark')
        })
      }
      await loginAsAdmin(page, baseURL)
      const snapshot = async (slug: string) => {
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        await page.screenshot({ path: `development/screenshots/ui-ux-repo-optimization/${slug}-${width}-${theme}-${suffix}.png`, fullPage: true, animations: 'disabled' })
      }

      await page.goto('/dashboard')
      await expect(page.locator('main')).toBeVisible()
      await page.waitForTimeout(1500)
      await snapshot('dashboard')

      await page.goto('/catalog/nodes')
      await expect(page.getByRole('heading', { name: '节点', exact: true })).toBeVisible()
      await page.waitForTimeout(1000)
      await snapshot('nodes')

      await page.goto('/catalog/sources')
      await expect(page.locator('main')).toBeVisible()
      await page.waitForTimeout(1000)
      await snapshot('sources')
    })
  }
}

async function expectStaticDialog(dialog: Locator) {
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.sp-dialog-panel')).toHaveCSS('animation-name', 'none')
  expect(await dialog.evaluate(el => getComputedStyle(el, '::backdrop').animationName)).toBe('none')
}

test('keeps home summary cards actionable and links each reminder to its plan', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await mockUserPages(page)
  await page.addInitScript(key => localStorage.setItem(key, '1'), `subpanel:expiry-reminder:${user.id}`)
  await page.route('**/api/me/subscriptions?view=account', route => route.fulfill({ json: {
    packages: [
      { ...packages[0], expiresAt: Date.now() + 86_400_000 },
      { ...packages[1], status: 'pending', activationStatus: 'pending' },
    ],
  } }))
  await page.goto('/home')
  const summary = page.getByRole('region', { name: '服务摘要' })
  await expect(summary.getByText(/点击查看/)).toHaveCount(0)
  await expect(summary.getByRole('button', { name: /有效订阅.*2/ })).toBeVisible()
  const reminders = page.getByRole('region', { name: '需要处理的事' })
  await expect(reminders.getByRole('link')).toHaveCount(2)
  for (const [index, name] of names.entries()) {
    await expect(reminders.getByRole('link', { name })).toHaveAttribute('href', `/me/plans/instance-${index}`)
  }
})

test('groups subscription actions, hides the definition, and clears the latest copy feedback', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await mockUserPages(page)
  await page.route('**/api/user/subscription/presentation', route => route.fulfill({ json: {
    ownsInstances: true, importPlatforms: [{ platform: 'mihomo', displayName: 'Mihomo' }], 
  } }))
  await page.goto('/subscriptions')
  const aggregate = page.getByRole('region', { name: '聚合订阅' })
  const definition = '包含当前账号所有可用订阅的节点'
  const bubble = aggregate.locator('.sp-hint-bubble')
  await expect(bubble).toHaveText(definition)
  await expect(aggregate.getByRole('heading', { name: '聚合订阅' })).toBeVisible()
  await expect(bubble).toBeHidden()
  await aggregate.getByRole('button', { name: definition }).click()
  await expect(bubble).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(bubble).toBeHidden()

  const first = page.locator('.upd-sub-package').nth(0)
  const second = page.locator('.upd-sub-package').nth(1)
  await expect(first.getByText('订阅详情', { exact: true })).toBeVisible()
  const importButton = first.getByRole('button', { name: '导入客户端' })
  await importButton.click()
  const dialog = page.getByRole('dialog', { name: '导入客户端' })
  await expectStaticDialog(dialog)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(importButton).toBeFocused()

  const copy = (row: Locator) => row.getByRole('button', { name: '复制单独链接' })
  const success = page.getByText('链接已复制', { exact: true })
  await copy(first).click()
  await expect(page.locator('.sp-toast').getByText('链接已复制').last()).toBeVisible()
  await copy(second).click()
  await expect(page.locator('.sp-toast').getByText('链接已复制').last()).toBeVisible()
  await expect(success).toHaveCount(1)
  await expect(success).toHaveCount(0, { timeout: 4000 })
})

test('shows node matches at the pager and distinguishes empty filtered views', async ({ page }) => {
  await mockUserPages(page)
  await page.route('**/api/user/subscription/node-browser?*', route => {
    const params = new URL(route.request().url()).searchParams
    const filtered = Boolean(params.get('q'))
    return route.fulfill({ json: {
      hasActiveSubscription: true, total: 20, matched: filtered ? 0 : 3, protocols: ['ss'],
      groups: params.get('view') === 'subscriptions' ? [{ ...subscriptions[0], count: 0 }] : [],
      nodes: filtered ? [] : nodes, nextCursor: filtered ? null : 'next-page',
    } })
  })
  await page.goto('/nodes')
  const pager = page.locator('.upd-pager')
  await expect(pager.getByText('匹配 3 个节点')).toBeVisible()
  await expect(pager.getByRole('button', { name: '下一页' })).toBeEnabled()
  const more = page.getByText('另 1 份', { exact: true })
  await more.click()
  await expect(more.locator('..').getByText(names[1], { exact: true })).toBeVisible()

  await page.goto('/nodes?q=missing')
  await expect(page.locator('.empty-state').getByText('没有匹配的节点', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '清除筛选' })).toBeVisible()
  await page.goto('/nodes?view=subscriptions&instance=instance-0&q=missing')
  const instances = page.getByRole('region', { name: '按订阅查看节点' })
  await expect(instances.locator('.empty-state').getByText('此订阅暂无匹配的节点')).toBeVisible()
  await expect(instances.getByRole('button', { name: '清除筛选' })).toHaveCount(0)
})

test('shows one no-plan message and restores focus after editing a profile', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const fixture = await mockUserPages(page, 0)
  const longUser = { ...fixture.user, username: 'long-user-'.repeat(8), email: 'address'.repeat(12) + '@example.test', display_name: names[0] }
  let finishSave = () => {}
  const pendingSave = new Promise<void>(resolve => { finishSave = resolve })
  await page.route('**/api/account/profile', async route => {
    const request = route.request()
    if (request.method() === 'PATCH') await pendingSave
    return route.fulfill({ json: {
      user: request.method() === 'PATCH' ? { ...longUser, ...request.postDataJSON() } : longUser,
      canChangeUsername: true, avatar: { url: null },
    } })
  })
  await page.goto('/me')
  const overview = page.getByRole('region', { name: '套餐概览' })
  await expect(overview.getByText('暂无套餐', { exact: true })).toHaveCount(1)
  await expect(overview.getByRole('link', { name: '去兑换套餐' })).toHaveAttribute('href', '/subscriptions')
  await expect(overview.getByRole('link', { name: /我的套餐/ })).toHaveAttribute('href', '/me/plans')
  const profile = page.getByRole('region', { name: '账户信息' })
  for (const text of [longUser.username, longUser.email, longUser.display_name]) {
    await expect(profile.getByText(text, { exact: true })).toHaveCSS('overflow-wrap', 'anywhere')
  }
  const edit = profile.getByRole('button', { name: '编辑显示名称' })
  await expect(profile.getByRole('button', { name: '改名' })).toBeVisible()
  await edit.click()
  const dialog = page.getByRole('dialog', { name: '编辑显示名称' })
  await expectStaticDialog(dialog)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(edit).toBeFocused()

  await edit.click()
  await dialog.getByRole('textbox', { name: '显示名称' }).fill('更新显示名称')
  await dialog.getByRole('button', { name: '保存' }).click()
  try {
    const spinner = dialog.locator('.sp-spinner')
    await expect(spinner).toBeVisible()
    await expect(spinner).toHaveCSS('animation-duration', '1.6s')
  } finally {
    finishSave()
  }
  await expect(dialog).toBeHidden()
  await expect(profile.getByText('更新显示名称', { exact: true })).toBeVisible()
})

async function mockAdmin(page: Page) {
  await page.route('**/api/bootstrap', route => route.fulfill({ json: {
    initialized: true, user: { ...user, id: 'uiux-admin', username: 'admin', role: 'admin' },
  } }))
}

const collectedAt = '2026-12-01T10:00:00.000Z'
const completed: RefreshJob = {
  id: 'counts', status: 'partial', trigger: 'manual', createdAt: collectedAt, startedAt: collectedAt,
  finishedAt: collectedAt, busy: 0, completed: 5, total: 5, succeeded: 3, failed: 2, skipped: 7, errorCode: null,
}
const noCounts = { ...completed, status: 'empty', completed: 0, total: 0, succeeded: 0, failed: 0, skipped: 0 } satisfies RefreshJob

for (const [scenario, job] of [['partial', completed], ['zero', noCounts], ['none', null]] as const) {
  test(`renders refresh counts for ${scenario}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await mockAdmin(page)
    const overview: AdminOverview = {
      generatedAt: collectedAt, availability: 'available',
      metrics: { collectedAt, availability: 'available', enabledNodes: 1, enabledSources: 1, enabledUsers: 1, expiringPlans: 0 },
      nodeRefresh: { collectedAt, availability: 'available', data: {
        current: null, lastAttempt: job, lastCompleted: job, lastAllSucceededAt: null,
      } },
      attentionItems: { collectedAt, availability: 'available', sourceFailures: 0, expiringPlans: 0 },
      systemStatuses: [], subscriptionAccess: { collectedAt, availability: 'no_data' },
    }
    await page.route('**/api/admin/overview', route => route.fulfill({ json: overview }))
    await page.route('**/api/admin/catalog/refresh-jobs', route => route.fulfill({ json: {
      jobs: [{ ...completed, status: 'running', finishedAt: null }],
    } }))
    await page.goto('/dashboard')
    await page.getByRole('button', { name: '更多', exact: true }).click()
    const section = page.getByRole('region', { name: '上次全局节点拉取' })
    await expect(section).toBeVisible()
    const chart = section.locator('.admin-overview-refresh-counts')
    if (!job) {
      await expect(section.getByText('尚未执行')).toBeVisible()
      await expect(chart).toHaveCount(0)
      return
    }
    await expect(chart.locator('dt')).toHaveText(['成功', '失败', '跳过（含范围外）'])
    await expect(chart.locator('dd')).toHaveText([job.succeeded, job.failed, job.skipped].map(String))
    const bars = chart.locator('.admin-overview-count-track > span')
    const widths = await bars.evaluateAll(elements => elements.map(element => element.getBoundingClientRect().width))
    if (scenario === 'zero') expect(widths).toEqual([0, 0, 0])
    else {
      expect(widths[1]).toBeGreaterThan(0)
      expect(widths[0] / widths[2]).toBeCloseTo(3 / 7, 2)
      expect(widths[1] / widths[2]).toBeCloseTo(2 / 7, 2)
    }
    await expect(bars.first()).toHaveCSS('animation-name', 'none')
    await section.getByRole('button', { name: '历史任务' }).click()
    await expect(section.locator('.empty-state').getByText('暂无已结束的任务')).toBeVisible()
  })
}

test('keeps the users dialog and toast accessible with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await mockAdmin(page)
  await page.route('**/api/admin/users?*', route => route.fulfill({ json: { users: [user], total: 1 } }))
  await page.route(`**/api/admin/users/${user.id}`, route => route.fulfill({ json: { user } }))
  await page.goto('/users')
  const trigger = page.locator('summary').filter({ visible: true }).and(page.getByLabel(`${user.username} 的操作`))
  const open = async () => {
    await trigger.click()
    await page.getByRole('menuitem', { name: '修改邮箱' }).click()
  }
  const dialog = page.getByRole('dialog', { name: '编辑' })
  await open()
  await expectStaticDialog(dialog)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()
  await open()
  await dialog.getByRole('textbox', { name: '邮箱' }).fill('reader@example.test')
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  const toast = page.locator('.sp-toast').filter({ has: page.getByRole('status') }).filter({ hasText: '邮箱已更新' })
  await expect(toast).toBeVisible()
  await expect(toast).toHaveCSS('animation-name', 'none')
})

test('picks plan nodes in the dialog, discards drafts, and persists the saved selection', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockAdmin(page)
  const names = Array.from({ length: 9 }, (_, index) => `测试节点 ${index + 1}`)
  const candidates = names.map((displayName, order) => ({
    nodeId: `fixture-node-${order}`, displayName, originalName: null, protocol: 'ss',
    regionLabel: null, sourceIds: [], enabled: true, relation: null, origin: null,
  }))
  let included: string[] = []
  const result = () => ({
    planId: 'uiux-plan', planName: '排序测试',
    members: candidates.filter(node => included.includes(node.nodeId))
      .map(node => ({ ...node, relation: 'included', origin: 'manual' })),
    sourceRules: [], outboundRename: null,
  })
  await page.route('**/api/admin/catalog', route => route.fulfill({ json: {
    schemaVersion: 2, revision: 1, updatedAt: collectedAt, sources: [], nodes: [],
  } }))
  await page.route('**/api/admin/plan-definitions/uiux-plan', route => route.fulfill({ json: { plan: {
    id: 'uiux-plan', name: '排序测试', description: '', remark: null, note: '',
    duration_seconds: null, enabled: true, archived_at: null, version: 1, status: 'enabled',
    nodeCount: included.length, userCount: 0, instanceCount: 0,
    created_at: collectedAt, updated_at: collectedAt,
  } } }))
  await page.route('**/api/admin/plan-definitions/uiux-plan/node-candidates*', route => route.fulfill({ json: {
    candidates: candidates.map(node => ({ ...node, relation: included.includes(node.nodeId) ? 'included' : null })),
  } }))
  await page.route('**/api/admin/plan-definitions/uiux-plan/nodes', route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON()
      included = [...new Set([...included, ...body.includedNodeIds])]
        .filter(id => !body.clearedNodeIds.includes(id) && !body.excludedNodeIds.includes(id))
    }
    return route.fulfill({ json: result() })
  })
  await page.goto('/plans/uiux-plan?tab=nodes')
  const picker = page.getByRole('dialog', { name: '选节点' })
  const openPickerButton = page.getByRole('button', { name: '选节点', exact: true })
  const retry = page.getByRole('alert').getByRole('button', { name: '重试', exact: true })
  await expect(openPickerButton.or(retry)).toBeVisible()
  if (await retry.isVisible()) await retry.click()
  const openPicker = async () => {
    await openPickerButton.click()
    await expect(picker.getByRole('checkbox', { name: `包含节点 ${names[0]}` })).toBeVisible()
  }

  await openPicker()
  await picker.getByRole('checkbox', { name: `包含节点 ${names[0]}` }).check()
  await picker.getByRole('button', { name: '取消', exact: true }).click()
  await picker.getByRole('button', { name: '放弃更改' }).click()
  await expect(picker).toBeHidden()
  expect(included).toEqual([])

  await openPicker()
  await expect(picker.getByRole('checkbox', { name: `包含节点 ${names[0]}` })).not.toBeChecked()
  await picker.getByRole('checkbox', { name: `包含节点 ${names[0]}` }).check()
  await picker.getByRole('checkbox', { name: `包含节点 ${names[1]}` }).check()
  await expect(picker.getByRole('status').filter({ hasText: '已包含 2 个' })).toBeVisible()
  await picker.getByRole('button', { name: '保存节点', exact: true }).click()
  await expect(picker).toBeHidden()
  expect(included).toEqual(['fixture-node-0', 'fixture-node-1'])
  await expect(page.getByText('包含节点（2）')).toBeVisible()

  await openPicker()
  await expect(picker.getByRole('checkbox', { name: `包含节点 ${names[0]}` })).toBeChecked()
  await expect(picker.getByRole('checkbox', { name: `包含节点 ${names[1]}` })).toBeChecked()
})

for (const theme of ['light', 'dark'] as const) {
  test(`shows the shared loading indicator in ${theme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'no-preference' })
    // Phase 6: the default theme is light; seed an explicit dark preference
    // so this test keeps asserting the dark rendering.
    if (theme === 'dark') {
      await page.addInitScript(() => {
        localStorage.setItem('subpanel.theme', 'dark')
        localStorage.setItem('subpanel:layout:guest:theme', 'dark')
      })
    }
    await mockUserPages(page)

    const holdResponse = () => {
      let release!: () => void
      const pending = new Promise<void>(resolve => { release = resolve })
      return { pending, release }
    }
    const bootstrap = holdResponse()
    const overview = holdResponse()
    await page.route('**/api/bootstrap', async route => {
      await bootstrap.pending
      await route.fallback()
    })
    await page.route('**/api/me/overview', async route => {
      await overview.pending
      await route.fallback()
    })

    const checkIndicator = async (status: Locator, label: string) => {
      await expect(status).toBeVisible()
      await expect(status).toHaveText(label)
      const indicator = status.locator('.sp-loading-indicator')
      await expect(indicator).toHaveAttribute('aria-hidden', 'true')
      await expect(status.locator('.sp-spinner, .sp-loading-bars')).toHaveCount(0)
      const dots = indicator.locator(':scope > span')
      await expect(dots).toHaveCount(3)
      for (const dot of await dots.all()) {
        await expect(dot).toBeVisible()
        await expect(dot).toHaveCSS('background-color', theme === 'light' ? 'rgb(17, 17, 17)' : 'rgb(240, 240, 240)')
      }

      const animationCount = () => indicator.evaluate(element => element.getAnimations({ subtree: true }).length)
      await expect.poll(animationCount).toBe(3)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await expect.poll(animationCount).toBe(0)
      await expect(dots.first()).toBeVisible()
      await expect(dots.first()).toHaveCSS('transform', 'none')
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await expect.poll(animationCount).toBe(3)
    }

    try {
      await page.goto('/home')
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await checkIndicator(page.getByRole('status').and(page.locator('main.loading-screen')), '正在加载')
      bootstrap.release()

      const summary = page.getByRole('region', { name: '服务摘要' })
      const status = summary.getByRole('status').filter({ hasText: '正在加载摘要' })
      await expect(status).toHaveAttribute('aria-live', 'polite')
      await checkIndicator(status, '正在加载摘要')
      overview.release()
      await expect(status).toHaveCount(0)
      await expect(summary.getByRole('button', { name: /有效订阅.*2/ })).toBeVisible()
    } finally {
      bootstrap.release()
      overview.release()
    }
  })
}
