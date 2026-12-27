import { expect, test, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const outDir = join(process.cwd(), 'development', 'screenshots', process.env.SKIN_SHOTS_DIR || 'skin-phase4-before')
mkdirSync(outDir, { recursive: true })

const shots = [
  ['dashboard', '/dashboard', 1440],
  ['dashboard', '/dashboard', 390],
  ['nodes', '/catalog/nodes', 1440],
  ['nodes', '/catalog/nodes', 390],
  ['system', '/system', 1440],
  ['system', '/system', 390],
] as const satisfies ReadonlyArray<readonly [string, string, number]>

async function mockShell(page: Page) {
  const user = { id: 'skin-admin', username: 'admin', role: 'admin', enabled: true, email: null, avatarUrl: null }
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    switch (path) {
      case '/api/bootstrap': return route.fulfill({ json: { initialized: true, user } })
      case '/api/account/profile': return route.fulfill({ json: { user, avatar: { url: null } } })
      case '/api/admin/overview': return route.fulfill({ json: {
        availability: 'available',
        metrics: { enabledNodes: 3, enabledSources: 2, enabledUsers: 1, expiringPlans: 0 },
        nodeRefresh: { data: {
          current: { id: 'job-now', status: 'running', trigger: 'manual', createdAt: '2026-12-03T06:00:00.000Z', startedAt: '2026-12-03T06:00:00.000Z', finishedAt: null, busy: 1, completed: 1, total: 2, succeeded: 1, failed: 0, skipped: 0, errorCode: null },
          lastCompleted: { id: 'job-last', status: 'success', trigger: 'scheduled', createdAt: '2026-12-03T05:00:00.000Z', startedAt: '2026-12-03T05:00:00.000Z', finishedAt: '2026-12-03T05:00:10.000Z', busy: 0, completed: 2, total: 2, succeeded: 1, failed: 0, skipped: 1, errorCode: null },
          lastAttempt: { id: 'job-last', status: 'success', trigger: 'scheduled', createdAt: '2026-12-03T05:00:00.000Z', startedAt: '2026-12-03T05:00:00.000Z', finishedAt: '2026-12-03T05:00:10.000Z', busy: 0, completed: 2, total: 2, succeeded: 1, failed: 0, skipped: 1, errorCode: null },
          lastAllSucceededAt: '2026-12-03T05:00:00.000Z',
        } },
        systemStatuses: [{ id: 'notifications', state: 'disabled' }],
        attentionItems: { sourceFailures: 0, expiringPlans: 0 },
        subscriptionAccess: { availability: 'no_data' },
      } })
      case '/api/admin/catalog': return route.fulfill({ json: {
        groups: [{ id: 'grp_1', name: '默认分组', sourceIds: ['src_1'], includedNodeIds: [], excludedNodeIds: [], nodeOrder: [], createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }],
        nodes: [
          { id: 'node_1', displayName: '示例节点一', protocol: 'vmess', server: 'node1.example', port: 443, sourceIds: ['src_1'], enabled: true, retained: true, order: 0, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' },
          { id: 'node_2', displayName: '示例节点二', protocol: 'vless', server: 'node2.example', port: 443, sourceIds: ['src_1'], enabled: true, retained: true, order: 1, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' },
        ],
        sources: [{ id: 'src_1', name: '示例来源', type: 'manual', enabled: true, keepOnFailure: false, warnings: [], createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }],
        revision: 1,
      } })
      case '/api/admin/system/registration': return route.fulfill({ json: { mode: 'closed' } })
      case '/api/admin/email-domains': return route.fulfill({ json: { domains: [] } })
      case '/api/admin/system/mail': return route.fulfill({ json: { configured: false, provider: null } })
      case '/api/admin/system/status': return route.fulfill({ json: { status: { databaseName: 'subpanel-d1', modules: [], migrations: [] } } })
      case '/api/admin/operations/status': return route.fulfill({ json: { ok: true, cron: null, tasks: [] } })
      default: return route.fulfill({ status: 404, json: {} })
    }
  })
}

for (const [name, path, width] of shots) {
  test(`${name}-${width}`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    await mockShell(page)
    await page.goto(path)
    if (name === 'dashboard') {
      await expect(page.getByRole('region', { name: '上次全局节点拉取' })).toBeVisible()
    } else if (name === 'nodes') {
      await expect(page.getByRole('heading', { name: '节点', exact: true })).toBeVisible()
    } else {
      await expect(page.getByRole('heading', { name: '注册', level: 2, exact: true })).toBeVisible()
    }
    await page.mouse.move(width - 1, 0)
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    await page.screenshot({ path: join(outDir, `${name}-${width}.png`), animations: 'disabled', caret: 'hide', scale: 'css' })
    expect(errors).toEqual([])
  })
}
