import { expect, test } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { defaultHomeShortcuts } from '../../../shared/home-shortcuts'

const outDir = join(process.cwd(), 'development', 'screenshots', process.env.SKIN_SHOTS_DIR || 'skin-phase5')
mkdirSync(outDir, { recursive: true })

const shareToken = 'v'.repeat(43)
test.use({ baseURL: process.env.SKIN_SHOTS_URL || 'http://127.0.0.1:4173' })
test.setTimeout(75_000)

const routes = {
  user: ['/home', '/subscriptions', '/nodes', '/me', '/me/plans', '/me/security', '/notices', '/kb', '/kb/1', '/tickets', '/tickets/1', '/apps'],
  admin: ['/dashboard', '/catalog/nodes', '/catalog/sources', '/plans', '/delivery/shares',
    '/delivery/redemptions', '/users', '/users/recycle-bin', '/invites', '/delivery/tickets', '/delivery/tickets/1', '/operations/notices',
    '/kb/manage', '/catalog/apps', '/system/registration', '/system/mail', '/notifications/policies',
    '/system/distribution', '/system/user-settings', '/system/status', '/activity-events', '/audit-logs', '/account'],
  public: ['/login', '/register', '/setup', '/invite/example', `/s/${shareToken}`],
} as const

const stamp = '2026-12-01T00:00:00.000Z'
const emptyList = { items: [], page: 1, pageSize: 20, total: 0 }
const ticket = { id: 1, userId: 'skin-user', username: 'user', title: '客户端设置', level: 0, status: 'open',
  createdAt: stamp, updatedAt: stamp, lastReplyBy: 'admin', lastReplyAt: stamp }
const thread = { ticket, replies: [
  { id: 1, ticketId: 1, authorRole: 'user', body: '请问如何导入订阅？', createdAt: stamp },
  { id: 2, ticketId: 1, authorRole: 'admin', body: '可在订阅页面选择导入客户端。', createdAt: stamp },
] }
const subscription = { source: 'plans', status: 'active', permanent: true, subscriptionUrl: 'https://subscription.example/s/example',
  importPlatforms: [{ platform: 'mihomo', displayName: 'Mihomo' }], hasAvailableNodes: true, nodeCount: 3, shareEnabled: true }
const article = { id: 1, categoryId: 1, categoryName: '使用指南', title: '配置客户端', published: true, sort: 0,
  createdAt: stamp, updatedAt: stamp, content: '选择对应平台后导入订阅。\n\n```text\nprofile: example\n```' }
const packageLink = { subscriptionUrl: 'https://subscription.example/s/••••••••', issued: true, copyable: true, nodeCount: 3 }
const activePackage = { ...packageLink, instanceId: 'instance-a', planId: 'plan-a', name: '标准套餐',
  status: 'active', activationStatus: 'activated', startsAt: Date.parse(stamp), expiresAt: null, nodeCount: 1 }
const member = { id: 'skin-user', username: 'user', role: 'user', enabled: true, email: null, avatarUrl: null }
const plans = { total: 2, active: 1, expired: 0, pending: 1, disabled: 0, accessStatus: 'active',
  validUntil: null, hasPermanentActivePlan: true }
const fixtures: Record<string, unknown> = {
  '/api/me/overview': { user: member, plans, nodeCount: 3, serverTime: stamp },
  '/api/me/plans': { items: [{ ...activePackage, bucket: 'active', createdAt: stamp }], summary: plans, nextCursor: null },
  '/api/me/subscriptions': { plans: { total: 2, active: 1 },
    aggregate: { ...packageLink, activationRequired: false, domainConfigured: true, activeCount: 1 },
    packages: [activePackage, { ...activePackage, instanceId: 'instance-b', name: '备用套餐', status: 'pending',
      activationStatus: 'pending', subscriptionUrl: null, issued: false, copyable: false }] },
  '/api/me/home-shortcuts': { items: defaultHomeShortcuts },
  '/api/notices': { notices: [{ id: 1, title: '服务更新', createdAt: stamp, publishedAt: stamp, body: '新版客户端已发布。' }], total: 1 },
  '/api/kb': { categories: [{ id: 1, name: '使用指南', articles: [article] }] },
  '/api/kb/articles/1': { article },
  '/api/apps': { downloadsEnabled: true, apps: [{ id: 'example', name: '示例客户端', description: '桌面订阅客户端', sortOrder: 0,
    platforms: [{ id: 'windows', platform: 'windows', downloadUrl: 'https://download.example/client', documentationUrl: null, sortOrder: 0 }] }] },
  '/api/register/config': { mode: 'open' },
  [`/api/shares/${shareToken}/meta`]: { meta: { subscriptionName: '示例分享', nodeCount: 2, nodeNames: ['示例节点'] } },
  '/api/tickets': { tickets: [ticket] },
  '/api/tickets/1': thread,
  '/api/admin/tickets/1': thread,
  '/api/user/subscription': subscription,
  '/api/user/subscription/presentation': { ...subscription, ownsInstances: true },
  '/api/user/subscription/node-browser': { hasActiveSubscription: true, total: 1, matched: 1, protocols: ['vless'], groups: [],
    nodes: [{ id: 'node-1', name: '示例节点', protocol: 'vless', subscriptions: [] }] },
  '/api/admin/overview': { availability: 'available', metrics: { enabledNodes: 3, enabledSources: 2, enabledUsers: 1, expiringPlans: 0 },
    nodeRefresh: { data: {} }, systemStatuses: [{ id: 'notifications', state: 'disabled' }],
    attentionItems: { sourceFailures: 0, expiringPlans: 0 }, subscriptionAccess: { availability: 'no_data' } },
  '/api/admin/plan-definitions': { plans: [] },
  '/api/admin/redeem-codes': { codes: [] },
  '/api/admin/users': { ...emptyList, users: [] },
  '/api/admin/audit-logs': { logs: [{ id: 'log-1', actor_user_id: 'skin-admin', action: 'user.updated',
    target_type: 'user', target_id: 'skin-user', created_at: stamp, detail: '' }], pagination: { total: 1, pageCount: 1 } },
  '/api/admin/activity-events': { events: [{ id: 'event-1', type: 'subscription.fetch', outcome: 'returned', occurred_at: Date.parse(stamp),
    trace_id: 'trace-example', subject_username: 'user', details: { subscriptionType: 'aggregate' } }], nextCursor: null },
  '/api/admin/system/status': { status: { databaseName: 'subpanel-d1', modules: [], migrations: [] } },
  '/api/admin/operations/status': { ok: true, cron: null, tasks: [] },
  '/api/admin/system/registration': { mode: 'closed' },
  '/api/admin/system/user-settings': { schemaVersion: 1, revision: 0, fields: {} },
  '/api/admin/system/user-navigation': { schemaVersion: 1, revision: 0, items: ['home', 'subscriptions', 'nodes', 'me'],
    defaultItems: ['home', 'subscriptions', 'nodes', 'me'], modules: { knowledge: true, downloads: true } },
  '/api/admin/system/home-shortcuts': { schemaVersion: 1, revision: 0, items: defaultHomeShortcuts.map(item => ({ ...item })),
    defaultItems: defaultHomeShortcuts.map(item => ({ ...item })), modules: { knowledge: true, downloads: true } },
  '/api/admin/email-domains': { domains: [] },
  '/api/admin/apps': { apps: [] },
  '/api/admin/tickets': { ...emptyList, tickets: [] },
  '/api/admin/kb/categories': { categories: [] },
  '/api/admin/kb/articles': { ...emptyList, articles: [] },
  '/api/admin/catalog': { revision: 1, groups: [], sources: [], nodes: [
    { id: 'node_1', displayName: '示例节点', protocol: 'vless', server: 'node.example', port: 443, sourceIds: [], enabled: true, retained: true, order: 0, createdAt: stamp, updatedAt: stamp },
  ] },
}

for (const [role, paths] of Object.entries(routes)) {
  for (const path of paths) {
    for (const width of [390, 1440]) {
      test(`${role} ${path} ${width}`, async ({ page }) => {
        const errors: string[] = []
        page.on('pageerror', error => errors.push(error.message))
        const user = role === 'public' ? null : { id: `skin-${role}`, username: role, role, enabled: true, email: null }
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
        await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
        await page.route('**/api/**', route => {
          const endpoint = new URL(route.request().url()).pathname
          const json = endpoint === '/api/bootstrap' ? { initialized: path !== '/setup', user }
            : endpoint === '/api/account/profile' ? { user, avatar: { url: null } }
              : fixtures[endpoint]
          return json === undefined ? route.fulfill({ status: 404, json: {} }) : route.fulfill({ json })
        })
        // A linked dependency directory may be outside Vite's serving allow list.
        await page.route('**/@fs/**/@fontsource-variable/**/*.woff2', route => {
          const match = new URL(route.request().url()).pathname.match(/@fontsource-variable\/(geist|inter|jetbrains-mono)\/files\/([\w-]+\.woff2)$/u)
          return match ? route.fulfill({ path: join(process.cwd(), 'node_modules', '@fontsource-variable', match[1], 'files', match[2]) }) : route.continue()
        })
        if (path.startsWith('/s/')) {
          // The public document goes through the domain gate before React starts.
          // Serve the local SPA shell so the share UI uses the mocked share API.
          await page.route(url => url.pathname === path, async route => {
            await route.fulfill({ response: await route.fetch({ url: new URL('/', route.request().url()).href }) })
          })
        }
        await page.goto(path, { waitUntil: 'domcontentloaded' })
        await expect(page).toHaveURL(url => path.startsWith('/invite/')
          ? url.pathname === '/register' && url.searchParams.get('inviteCode') === 'example'
          : url.pathname === path)
        await expect(page.locator(role === 'public' ? '.auth-panel' : '.workspace')).toBeVisible()
        await page.waitForLoadState('networkidle')
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        await page.mouse.move(width - 1, 0)
        await page.screenshot({
          path: join(outDir, `${role}-${(path.startsWith('/s/') ? 'share' : path.slice(1).replaceAll('/', '-'))}-${width}.png`),
          animations: 'disabled', caret: 'hide', scale: 'css',
        })
        expect(errors).toEqual([])
      })
    }
  }
}
