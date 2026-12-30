import { seedRegisterVerification } from './verification-fixture'
import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import type { AdminOverview, RefreshJob } from '../../../shared/admin-overview'

test.use({ trace: 'off', screenshot: 'off' })

const adminPassword = process.env.SUBPANEL_PR4_ADMIN_PASSWORD ?? 'correct horse battery staple'
const collectedAt = '2026-12-01T10:00:00.000Z'
const longDomain = `${'a'.repeat(60)}.${'b'.repeat(60)}.example.test`
const longError = 'SOURCE_REFRESH_'.repeat(12)
const completed: RefreshJob = {
  id: 'pr4-completed', status: 'partial', trigger: 'scheduled', createdAt: collectedAt, startedAt: collectedAt,
  finishedAt: collectedAt, busy: 0, completed: 2, total: 2, succeeded: 1, failed: 1, skipped: 0, errorCode: longError,
}
const running: RefreshJob = { ...completed, id: 'pr4-running', status: 'running', finishedAt: null, completed: 1, failed: 0 }
const overview: AdminOverview = {
  generatedAt: collectedAt, availability: 'available',
  metrics: { collectedAt, availability: 'available', enabledNodes: 1, enabledSources: 1, enabledUsers: 1, expiringPlans: 1 },
  attentionItems: { collectedAt, availability: 'available', sourceFailures: 1, expiringPlans: 1 },
  nodeRefresh: { collectedAt, availability: 'available', data: {
    current: null, lastAttempt: completed, lastCompleted: completed, lastAllSucceededAt: collectedAt,
  } },
  systemStatuses: [{ id: 'sources', state: 'error', availability: 'available', collectedAt, reason: longError }],
  subscriptionAccess: { collectedAt, availability: 'no_data' },
}

async function write<T>(request: APIRequestContext, origin: string, path: string, data: unknown, method = 'POST') {
  const result = await request.fetch(path, { method, data, headers: { origin } })
  expect(result.ok(), `${method} ${path} returned ${result.status()}`).toBe(true)
  return (result.status() === 204 ? undefined : await result.json()) as T
}

async function before(first: Locator, second: Locator) {
  await expect(first).toBeVisible()
  await expect(second).toBeVisible()
  const firstBox = (await first.boundingBox())!
  const secondBox = (await second.boundingBox())!
  expect(firstBox.y + firstBox.height).toBeLessThanOrEqual(secondBox.y)
}

async function withinViewport(page: Page, control: Locator) {
  await control.scrollIntoViewIfNeeded()
  const rect = (await control.boundingBox())!
  expect(rect.x).toBeGreaterThanOrEqual(0)
  expect(rect.x + rect.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  await expect(control).toBeInViewport()
}

test('overview, account and subscriptions at 390, 768 and 1440 px in both themes', async ({ browser, page, baseURL, context }, testInfo) => {
  test.setTimeout(150_000)
  const origin = new URL(baseURL!).origin
  const admin = await browser.newContext()
  try {
    const bootstrap = await admin.request.get('/api/bootstrap')
    expect(bootstrap.ok()).toBe(true)
    if (!(await bootstrap.json()).initialized) {
      await write(admin.request, origin, '/api/setup', {
        username: 'admin', password: adminPassword, setupSecret: process.env.BOOTSTRAP_SECRET,
      })
    }
    await write(admin.request, origin, '/api/login', { username: 'admin', password: adminPassword })
    const tag = randomUUID().slice(0, 8)
    const username = `review-pr4-${tag}`
    const password = 'review PR4 test password'
    await write(admin.request, origin, '/api/admin/system/registration', { mode: 'invite' }, 'PUT')
    const { invitations: [invite] } = await write<{ invitations: Array<{ code: string }> }>(admin.request, origin, '/api/admin/invitations', { type: 'batch', count: 1 })
    const { user } = await write<{ user: { id: string } }>(context.request, origin, '/api/register', {
      username, password, email: `${username}@example.com`, inviteCode: invite.code,
      code: await seedRegisterVerification(`${username}@example.com`),
    })
    await write(admin.request, origin, '/api/admin/catalog/sources', {
      type: 'manual', name: username, content: `ss://${btoa('aes-128-gcm:fixture')}@${tag}.example.test:8388#${username}`,
    })
    const { nodes } = await write<{ nodes: Array<{ id: string }> }>(admin.request, origin, '/api/admin/catalog', undefined, 'GET')
    const planName = `${'长中文套餐名称'.repeat(5)}-${tag}`
    const { plan } = await write<{ plan: { id: string } }>(admin.request, origin, '/api/admin/plan-definitions', {
      name: planName, durationSeconds: null,
    })
    await write(admin.request, origin, `/api/admin/plan-definitions/${plan.id}/nodes`, { includedNodeIds: [nodes[0].id] }, 'PUT')
    const usersPath = `/api/admin/users/${user.id}/plans`
    const { instance } = await write<{ instance: { id: string } }>(admin.request, origin, usersPath, {
      planId: plan.id, durationMode: 'permanent', startsAt: Date.now() - 60_000, idempotencyKey: randomUUID(),
    })
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const adminPage = await admin.newPage()
    let active = false
    await adminPage.route('**/api/admin/overview', route => route.fulfill({ json: {
      ...overview, nodeRefresh: { ...overview.nodeRefresh, data: { ...overview.nodeRefresh.data, current: active ? running : null } },
    } }))
    await adminPage.route('**/api/admin/catalog/refresh-jobs/pr4-running', route => route.fulfill({ json: { job: running } }))
    await adminPage.route('**/api/admin/catalog/refresh-jobs/pr4-completed/items', route => route.fulfill({ json: { items: [] } }))
    await adminPage.route('**/api/admin/catalog/refresh-jobs', route => route.fulfill({ json: { jobs: [completed] } }))
    await adminPage.route(`**${usersPath}?limit=50*`, async route => {
      const response = await route.fetch()
      const result = await response.json()
      await route.fulfill({ response, json: { ...result, aggregate: { ...result.aggregate, subscriptionUrl: `https://${longDomain}/s/••••••••` } } })
    })
    await adminPage.route('**/api/admin/distribution/grant', route => route.request().method() === 'POST'
      ? route.fulfill({ status: 409, json: { error: { code: 'ASSIGNMENT_CONFLICT', message: '模拟分配失败' } } })
      : route.fallback())
    const sizes = [{ width: 390, height: 844 }, { width: 768, height: 900 }, { width: 1440, height: 1000 }]
    for (const colorScheme of ['light', 'dark'] as const) {
      for (const size of sizes) {
        await test.step(`${size.width}px ${colorScheme}`, async () => {
          for (const tab of [adminPage, page]) {
            await tab.setViewportSize(size)
            await tab.emulateMedia({ colorScheme })
          }
          // Phase 6: the default theme is light. The light iteration already
          // seeded the admin layout JSON with 'light', so for dark the stored
          // preferences themselves must be rewritten before navigating —
          // seeding subpanel.theme alone would no longer take effect.
          if (colorScheme === 'dark') {
            for (const tab of [adminPage, page]) {
              await tab.evaluate(() => {
                localStorage.setItem('subpanel.theme', 'dark')
                localStorage.setItem('subpanel:layout:guest:theme', 'dark')
                const adminKeys: string[] = []
                for (let i = 0; i < localStorage.length; i++) {
                  const key = localStorage.key(i)
                  if (key?.startsWith('subpanel:layout:admin:')) adminKeys.push(key)
                }
                for (const key of adminKeys) {
                  const value = JSON.parse(localStorage.getItem(key)!)
                  localStorage.setItem(key, JSON.stringify({ ...value, theme: 'dark' }))
                }
              })
            }
          }
          const screenshot = async (tab: Page, name: string) => {
            if (process.env.SUBPANEL_PR4_SCREENSHOTS === '1') {
              await tab.screenshot({ path: testInfo.outputPath(`${name}-${size.width}-${colorScheme}.png`), fullPage: true })
            }
          }
          active = false
          await adminPage.goto('/dashboard')
          await expect(adminPage.locator('html')).toHaveAttribute('data-theme', colorScheme)
          const metrics = adminPage.getByRole('navigation', { name: '资源概览' })
          const attention = adminPage.getByRole('region', { name: '待处理异常' })
          const history = adminPage.getByRole('region', { name: '上次全局节点拉取' })
          await before(metrics, attention)
          await expect(history).toBeHidden()
          await expect(attention).toHaveAttribute('aria-busy', 'false')
          const overviewMore = adminPage.getByRole('button', { name: '更多', exact: true })
          const attentionBefore = (await attention.boundingBox())!
          await overviewMore.click()
          await expect(history).toBeVisible()
          const attentionAfter = (await attention.boundingBox())!
          for (const axis of ['x', 'y', 'width', 'height'] as const) {
            expect(Math.abs(attentionAfter[axis] - attentionBefore[axis]), `待处理异常区的 ${axis} 变化`)
              .toBeLessThanOrEqual(1)
          }
          await expect(history.getByRole('button', { name: '来源结果' })).toHaveAttribute('aria-expanded', 'false')
          await expect(history.getByRole('button', { name: '历史任务' })).toHaveAttribute('aria-expanded', 'false')
          if (size.width === 390) {
            const status = adminPage.getByRole('region', { name: '运行状态' })
            await expect(status.getByText('最近结果：')).toBeVisible()
            await expect(status.locator('.admin-overview-recent')).toHaveCSS('overflow-wrap', 'anywhere')
          }
          active = true
          await adminPage.reload()
          await before(metrics, attention)
          await expect(adminPage.locator('.sp-toast-message').getByText('拉取中 1/2', { exact: true })).toBeVisible()
          await overviewMore.click()
          await expect(adminPage.getByRole('dialog', { name: '更多' })
            .locator('.sp-toast-message').getByText('拉取中 1/2', { exact: true })).toBeVisible()
          await screenshot(adminPage, 'overview')
          await history.getByRole('button', { name: '来源结果' }).click()
          const sources = adminPage.getByRole('dialog', { name: '来源结果' })
          await expect(sources.getByText('暂无来源')).toBeVisible()
          await adminPage.keyboard.press('Escape')
          await expect(sources).toBeHidden()
          await expect(history).toBeVisible()
          await history.getByRole('button', { name: '历史任务' }).click()
          await expect(adminPage.getByRole('dialog', { name: '历史任务' }).getByRole('button', { name: /部分成功/ })).toBeVisible()

          await adminPage.goto(`/users/${user.id}`)
          await expect(adminPage.getByRole('button', { name: '分配套餐', exact: true })).toBeVisible()
          const row = adminPage.getByRole('row').filter({ hasText: planName })
          const view = row.getByRole('button', { name: `查看 ${planName}` })
          const more = row.getByRole('button', { name: `${planName} 的操作` })
          await expect(adminPage.getByText(`https://${longDomain}/s/••••••••`)).toHaveCSS('overflow-wrap', 'anywhere')
          await withinViewport(adminPage, more)
          await screenshot(adminPage, 'account')
          await more.focus()
          await adminPage.keyboard.press('Enter')
          const actions = row.getByRole('group', { name: '行操作' })
          await expect(actions).toBeVisible()
          await withinViewport(adminPage, view)
          await adminPage.keyboard.press('Tab')
          await expect(actions.getByRole('button', { name: '复制链接' })).toBeFocused()
          await adminPage.keyboard.press('Escape')
          await expect(actions).toBeHidden()
          await expect(more).toBeFocused()
          await adminPage.keyboard.press('Space')
          await actions.getByRole('button', { name: '暂停', exact: true }).click()
          const pause = adminPage.getByRole('dialog', { name: '暂停套餐' })
          await expect(pause).toContainText(instance.id)
          await pause.getByRole('button', { name: '取消' }).click()
          await expect(more).toBeFocused()

          if (size.width === 390 && colorScheme === 'light') {
            await adminPage.getByRole('button', { name: '分配套餐', exact: true }).click()
            const assignment = adminPage.getByRole('dialog', { name: '分配套餐' })
            await assignment.getByLabel('选择套餐').click()
            await assignment.getByRole('option', { name: planName, exact: true }).click()
            await assignment.getByLabel('分配时长').click()
            await assignment.getByRole('option', { name: '自定义天数' }).click()
            await assignment.getByLabel('分配天数').click()
            await assignment.getByRole('option', { name: '45', exact: true }).click()
            await assignment.getByRole('button', { name: '分配套餐', exact: true }).click()
            await expect(assignment.getByRole('list', { name: '分配结果' })).toHaveAttribute('aria-live', 'polite')
            await expect(assignment.getByRole('list', { name: '分配结果' })).toContainText('分配失败')
            await expect(assignment.getByLabel('选择套餐')).toHaveText(planName)
            await expect(assignment.getByLabel('分配天数')).toHaveText('45')
          }

          await page.goto('/subscriptions')
          await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
          const aggregate = page.getByRole('region', { name: '聚合订阅' })
          const packages = page.getByRole('region', { name: '我的套餐' })
          const packageRow = packages.getByRole('listitem').filter({ hasText: planName })
          await before(aggregate, packages)
          await screenshot(page, 'subscriptions')
          await withinViewport(page, packageRow.getByRole('button', { name: '复制单独链接' }))
          await aggregate.getByRole('button', { name: '复制聚合链接' }).click()
          await expect(page.locator('.sp-toast-message').last()).toHaveText('链接已复制')
          await packageRow.getByRole('button', { name: '复制单独链接' }).click()
          await expect(page.locator('.sp-toast-message').last()).toHaveText('链接已复制')
          const importButton = aggregate.getByRole('button', { name: '导入客户端' })
          await importButton.focus()
          await page.keyboard.press('Enter')
          const importer = page.getByRole('dialog', { name: '导入客户端' })
          await expect(importer.getByRole('button', { name: /复制.*链接/ }).first()).toBeVisible()
          await page.keyboard.press('Escape')
          await expect(importer).toBeHidden()
          await expect(importButton).toBeFocused()
        })
      }
    }
  } finally {
    await admin.close()
  }
})
