import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import type { PlanDetail } from '../../src/features/plans/my-plan-model'
import type { UserSummary } from '../../src/app/api'

const now = '2026-12-01T04:00:00.000Z'
const startsAt = Date.parse('2026-11-20T04:00:00.000Z')
const expiresAt = Date.parse('2026-12-20T04:00:00.000Z')
const admin: UserSummary = { id: 'baseline-admin', username: 'admin', role: 'admin', enabled: true }
const member: UserSummary = { id: 'baseline-member', username: 'sample-member', role: 'user', enabled: true }
const users: UserSummary[] = [
  { ...admin, email: 'admin@example.com' },
  { ...member, email: 'sample-member@example.com', subscriptionCount: 1 },
  { ...member, id: 'baseline-disabled', username: 'paused-member', email: 'paused-member@example.com', enabled: false },
]
const items = ['home', 'subscriptions', 'nodes', 'me']
const plan: PlanDetail = {
  instanceId: 'baseline-plan', planId: 'baseline-product', name: '标准月度套餐',
  description: '每月个人使用套餐', status: 'active', bucket: 'active',
  startsAt, expiresAt, createdAt: new Date(startsAt).toISOString(), updatedAt: now,
  remainingSeconds: (expiresAt - Date.parse(now)) / 1000, source: 'admin',
  nodeGroupCount: 1, nodeGroups: [{ id: 'baseline-group', name: '常用节点', enabled: true }],
  activationStatus: 'activated', activatedAt: startsAt,
}

const samples = [
  {
    name: 'users', path: '/users', user: admin, heading: '用户管理',
    title: '.workspace-topbar h1', section: '.content-stack', row: '.usr-table tbody tr',
    field: '.usr-person .usr-name', help: '.usr-person .usr-meta',
    actions: '.content-page-actions button', primary: '.content-page-actions .primary',
  },
  {
    name: 'user-navigation', path: '/system/user-navigation', user: admin, heading: '系统设置',
    title: '.workspace-topbar h1', section: '.content-section', row: '.user-navigation-items li',
    field: '.user-navigation-items li:last-child .user-navigation-name',
    help: '.user-navigation-items li:last-child small',
    actions: '.content-section > .settings-action-bar > button',
    primary: '.content-section > .settings-action-bar > .primary',
  },
  {
    name: 'plan-detail', path: '/me/plans/baseline-plan', user: member, heading: plan.name,
    title: '.page-header h1', section: '.upd-plan-detail', row: '.content-detail-list > div',
    field: '.upd-plan-range', help: '.upd-plan-description',
    actions: '.upd-plan-actions .button', primary: '.upd-plan-actions .primary',
  },
] as const

const fonts = [
  ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '57f73e11f51999432bf7ab22ce55b6f945d5eca1bf824404cfa9ec2e3718c84e'],
  ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 'a4c5bc453ca281d90ea079e596da7ae0dfeb5777497c29ec254e76d97ff6f890'],
  ['/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', 'b76b0433203017ca80401b2ee0dd69350349871c4b19d504c34dbdd80541690a'],
  ['/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc', 'faa5f3656a78b2e2d450d27fe8382c778bc2b6bb5ea29c986664a6a435056ceb'],
]

test.beforeAll(async ({ browser }) => {
  expect(test.info().config.updateSnapshots).toBe('none')
  expect(browser.version()).toBe('159.0.8154.6')
  for (const [path, digest] of fonts) {
    expect(createHash('sha256').update(await readFile(path)).digest('hex'), path).toBe(digest)
  }
})

for (const sample of samples) {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    for (const theme of ['light', 'dark'] as const) {
      const name = `${sample.name}-${viewport.width}-${theme}.png`
      test(name, async ({ page, baseURL }, info) => {
        const current = process.env.SUBPANEL_BASELINE_CANDIDATE
        if (current && current !== name) throw new Error('Filter to exactly one named candidate with --grep.')
        const origin = new URL(baseURL!).origin
        const unexpected: string[] = []
        const errors: string[] = []
        const served = new Set<string>()
        const endpoints = new Map<string, object>([['/api/bootstrap', { initialized: true, user: sample.user }]])
        endpoints.set('/api/account/profile', { user: sample.user, avatar: { url: '' }, session: null })
        if (sample.name === 'users') {
          endpoints.set('/api/admin/users', { users, total: users.length, page: 1, pageSize: 20 })
        } else if (sample.name === 'user-navigation') {
          endpoints.set('/api/admin/system/user-navigation', {
            schemaVersion: 1, revision: 7, items, defaultItems: items, modules: { knowledge: true, downloads: false },
          })
        } else {
          endpoints.set('/api/user/navigation', { schemaVersion: 1, revision: 7, items })
          endpoints.set('/api/me/plans/baseline-plan', { plan })
          endpoints.set('/api/me/plans/baseline-plan/members', { sharingAllowed: false, members: [] })
        }
        page.on('pageerror', error => errors.push(error.message))
        await page.route('**/*', async route => {
          const request = route.request()
          const { origin: requestOrigin, pathname } = new URL(request.url())
          if (requestOrigin === origin && !pathname.startsWith('/api/')) return route.continue()
          const fixture = requestOrigin === origin && request.method() === 'GET' && endpoints.get(pathname)
          if (!fixture) {
            unexpected.push(`${request.method()} ${request.url()}`)
            return route.abort()
          }
          served.add(pathname)
          return route.fulfill({ json: fixture })
        })
        await page.clock.setFixedTime(new Date(now))
        await page.setViewportSize(viewport)
        await page.emulateMedia({ colorScheme: theme })
        // Phase 6 default preference is light and no longer follows the OS.
        // Dark baselines have to opt in, or data-theme stays light.
        if (theme === 'dark') {
          await page.addInitScript(() => {
            localStorage.setItem('subpanel.theme', 'dark')
            localStorage.setItem('subpanel:layout:guest:theme', 'dark')
          })
        }
        await page.goto(sample.path)
        await expect(page).toHaveURL(origin + sample.path)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        await expect(page.getByRole('heading', { name: sample.heading, exact: true, level: 1 })).toBeVisible()
        if (sample.name === 'users') {
          await expect(page.locator('.usr-table tbody tr')).toHaveCount(users.length)
          await expect(page.getByRole('link', { name: member.username })).toBeVisible()
        } else if (sample.name === 'user-navigation') {
          await expect(page.getByRole('navigation', { name: '底栏预览' }).locator('.dock-item')).toHaveText(['首页', '订阅', '节点', '我的'])
          await expect(page.getByRole('button', { name: '保存', exact: true })).toBeDisabled()
        } else {
          await expect(page.getByText('暂无成员')).toBeVisible()
          if (viewport.width === 390) {
            await expect(page.getByRole('navigation', { name: '快捷导航' }).getByRole('link')).toHaveText(['首页', '订阅', '节点', '我的'])
          }
        }
        await expect.poll(() => [...served].sort()).toEqual([...endpoints.keys()].sort())
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        expect(unexpected).toEqual([])
        expect(errors).toEqual([])

        const options = { animations: 'disabled', caret: 'hide', scale: 'css' } as const
        if (current) {
          await page.screenshot({ ...options, path: info.outputPath(name) })
        } else {
          // Fail explicitly on a missing baseline, before Playwright can create one.
          const expected = await readFile(info.snapshotPath(name))
          await expect(page).toHaveScreenshot(name, options)
          const actual = await page.screenshot(options)
          if (!expected.equals(actual)) {
            await writeFile(info.outputPath(name), actual)
            throw new Error(`PNG bytes differ for ${name} despite the screenshot matcher passing.`)
          }
        }

        const layout = await page.evaluate(selectors => {
          function describe(selector: string) {
            const element = document.querySelector(selector)!
            const { x, y, width, height, right, bottom } = element.getBoundingClientRect()
            const css = getComputedStyle(element)
            return {
              selector, x, y, width, height, right, bottom,
              maxWidth: css.maxWidth, minHeight: css.minHeight,
              gap: css.gap, padding: css.padding, margin: css.margin, fontFamily: css.fontFamily,
              fontSize: css.fontSize, lineHeight: css.lineHeight, color: css.color,
              background: css.backgroundColor, borderColor: css.borderBottomColor,
            }
          }
          const title = describe(selectors.title)
          const section = describe(selectors.section)
          const field = describe(selectors.field)
          const help = describe(selectors.help)
          const tokens = getComputedStyle(document.documentElement)
          return {
            workspace: describe('.workspace-content'),
            content: describe('.content-page'),
            detailStack: document.querySelector('.upd-plans.page-stack') ? describe('.upd-plans.page-stack') : null,
            title, section, titleToSectionPx: section.y - title.bottom,
            row: describe(selectors.row), field, help,
            fieldToHelpPx: { horizontal: help.x - field.right, vertical: help.y - field.bottom },
            actionOrder: [...document.querySelectorAll(selectors.actions)].map(element => element.textContent?.trim()),
            primaryAtInitialScroll: describe(selectors.primary),
            tokens: Object.fromEntries([
              '--size-content-max', '--space-page-inline', '--space-page-module', '--size-table-row',
              '--space-1', '--space-2', '--space-3', '--space-4', '--space-5',
              '--size-page-button', '--size-touch-target', '--font-page-title', '--font-body',
              '--color-primary', '--color-text-muted', '--color-border', '--color-surface',
            ].map(token => [token, tokens.getPropertyValue(token).trim()])),
          }
        }, sample)

        const primary = page.locator(sample.primary)
        await primary.scrollIntoViewIfNeeded()
        const primaryAfterScroll = await primary.evaluate(element => {
          const { x, y, width, height } = element.getBoundingClientRect()
          const hit = document.elementFromPoint(x + width / 2, y + height / 2)
          return { x, y, width, height, centerHit: !!hit && element.contains(hit) }
        })
        await writeFile(info.outputPath('layout.json'), JSON.stringify({ ...layout, primaryAfterScroll }, null, 2) + '\n')
        expect(primaryAfterScroll.centerHit).toBe(true)
      })
    }
  }
}
