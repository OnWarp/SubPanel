import { createMcpRoutes, mcpManagementRoutes } from './mcp/routes.js'
import { adminOverviewRoutes } from './admin/overview.js'
import { createNotificationRoutes } from './notifications/routes.js'
import { createNotificationCenterRoutes, createNotificationUserRoutes } from './notifications/core/routes.js'
import { createTelegramWebhookRoutes } from './notifications/telegram-webhook.js'
import { activityRoutes } from './activity/routes.js'
import { compileJobRoutes } from './delivery/compile-jobs.js'
import { adminManagementRoutes } from './admin/routes.js'
import { auditAdminMutation } from './admin/audit.js'
import { Hono, type Context } from 'hono'
import type { AppEnv } from './app-env.js'
import { accountRoutes } from './accounts/account-routes.js'
import { adminAccountRoutes } from './accounts/admin-routes.js'
import { adminGuard, requireAdmin, requireAuth } from './accounts/auth.js'
import { publicAccountRoutes } from './accounts/public-routes.js'
import { adminRegistrationRoutes, registrationRoutes } from './accounts/registration-routes.js'
import { catalogRoutes } from './catalog/routes.js'
import { ApiError } from './platform/api-error.js'
import { noStore, originGuard, securityHeaders, shellContentSecurityPolicy } from './platform/http.js'
import { userNodeRoutes } from './delivery/user-nodes.js'
import { adminAppRoutes, userAppRoutes } from './apps/routes.js'
import { adminClientAppRoutes, userClientAppRoutes } from './client-apps/routes.js'
import { adminShareRoutes, shareRoutes } from './shares/routes.js'
import { readReadiness } from './operations/readiness.js'
import { readCronTasks } from './operations/cron-task-status.js'
import { readCronStatus } from './operations/cron.js'
import { getUserNavigation } from './system/user-navigation.js'
import { getUserEffectiveSettings } from './system/user-settings.js'
import { getUserHomeShortcuts } from './system/home-shortcuts.js'
import { adminSystemRoutes } from './system/routes.js'
import { hostGate } from './domains/host-gate.js'
import { adminDomainRoutes, domainProbeRoutes, publicSystemRoutes, userDomainRoutes } from './domains/routes.js'
import { maintenanceGate } from './site/maintenance.js'
import { PublicSiteConfigService } from './site/public-config-service.js'
import { adminSiteSettingsRoutes, publicSiteRoutes } from './site/routes.js'
import { unifiedAdminRoutes, unifiedPublicRoutes, unifiedUserRoutes } from './delivery/unified-routes.js'
import { adminNoticeRoutes, adminTicketRoutes, noticeRoutes, userTicketRoutes } from './tickets/routes.js'
import { adminPhase3Routes, userPhase3Routes } from './plans/routes.js'
import { adminKbRoutes, userKbRoutes } from './kb/routes.js'

export const app = new Hono<AppEnv>()

app.use('*', securityHeaders)
app.use('/api/*', (c, next) => {
  if (c.req.path === '/api/public/site' || c.req.path.startsWith('/api/public/site/assets/')) {
    return next().then(() => {
      if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store')
    })
  }
  return noStore(c, next)
})
app.use('/api/*', originGuard)
app.use('/s/*', subscriptionPrivacy)
app.use('/sub/*', subscriptionPrivacy)

async function subscriptionPrivacy(c: Context<AppEnv>, next: () => Promise<void>) {
  c.header('Cache-Control', 'private, no-store')
  c.header('Referrer-Policy', 'no-referrer')
  await next()
}
app.get('/api/health', c => c.json({ ok: true }))
app.get('/api/readiness', async c => {
  const result = await readReadiness(c.env)
  return c.json(result, result.status === 'ok' ? 200 : 503)
})

app.use('*', hostGate)
app.route('/', createMcpRoutes())
app.use('*', maintenanceGate)

// Telegram binding webhook (P3). Public and exempt from the Origin guard
// (Telegram sends no Origin header); it authenticates via the secret token
// header instead.
app.route('/api/telegram', createTelegramWebhookRoutes())

app.get('/robots.txt', async (c) => {
  const { indexingEnabled } = await new PublicSiteConfigService(c.env.DB).get()
  const publicPages = indexingEnabled ? 'Allow: /login$\nAllow: /login/$\nAllow: /register$\nAllow: /register/$\n' : ''
  return c.text(`User-agent: *\n${publicPages}Disallow: /\n`, 200, { 'Cache-Control': 'no-cache' })
})

app.route('/api', publicSiteRoutes)
app.route('/api', publicAccountRoutes)
app.route('/api', registrationRoutes)

app.use('/api/account', requireAuth)
app.use('/api/account/*', requireAuth)
app.route('/api/account', accountRoutes)
app.route('/api/me', userPhase3Routes)
app.use('/api/me/notifications', requireAuth)
app.use('/api/me/notifications/*', requireAuth)
app.route('/api/me/notifications', createNotificationUserRoutes())
app.use('/api/subscriptions', requireAuth)
app.use('/api/subscriptions/*', requireAuth)
app.use('/api/user/subscriptions', requireAuth)
app.use('/api/user/subscriptions/*', requireAuth)
app.get('/api/user/navigation', requireAuth, getUserNavigation)
app.get('/api/user/settings', requireAuth, getUserEffectiveSettings)
app.get('/api/me/home-shortcuts', requireAuth, getUserHomeShortcuts)
app.use('/api/user/nodes', requireAuth)
app.use('/api/user/nodes/*', requireAuth)
app.use('/api/apps', requireAuth)
app.use('/api/apps/*', requireAuth)
app.use('/api/tickets', requireAuth)
app.use('/api/tickets/*', requireAuth)
app.use('/api/notices', requireAuth)
app.use('/api/notices/*', requireAuth)
app.use('/api/kb', requireAuth)
app.use('/api/kb/*', requireAuth)

app.use('/api/admin/activity-events', subscriptionPrivacy)
app.use('/api/admin/activity-events/*', subscriptionPrivacy)
app.use('/api/admin/*', requireAuth)
const requireDomainAdmin = adminGuard('FORBIDDEN')
app.use('/api/admin/*', (c, next) => {
  const domainManagement = /^\/api\/admin\/system\/(?:domains(?:\/|$)|domain-restriction$)/.test(c.req.path)
  return (domainManagement ? requireDomainAdmin : requireAdmin)(c, next)
})
app.use('/api/admin/*', auditAdminMutation)
app.route('/api/admin', mcpManagementRoutes)
app.get('/api/admin/operations/status', async c => {
  return c.json({ ok: true, cron: await readCronStatus(c.env.DATA), tasks: await readCronTasks(c.env.DB) })
})
app.route('/api/admin', adminManagementRoutes)
app.route('/api/admin', adminOverviewRoutes)
app.route('/api/admin', activityRoutes)
app.route('/api/admin', createNotificationRoutes())
app.route('/', createNotificationCenterRoutes())
app.route('/api/admin', adminAccountRoutes)
app.route('/api/admin', adminPhase3Routes)
app.route('/api/admin', adminRegistrationRoutes)
app.route('/api/admin', adminSystemRoutes)
app.route('/api/admin', adminDomainRoutes)
app.route('/api/admin', adminSiteSettingsRoutes)
app.route('/api/admin', adminTicketRoutes)
app.route('/api/admin', adminNoticeRoutes)
app.route('/api/admin', adminKbRoutes)
app.route('/api/account', userDomainRoutes)
app.route('/api', publicSystemRoutes)
app.route('/', domainProbeRoutes)
app.route('/api/admin/catalog', catalogRoutes)
app.route('/api/admin/compile-jobs', compileJobRoutes)
app.route('/api/user/nodes', userNodeRoutes)
app.route('/api/shares', shareRoutes)
app.route('/api/admin', adminShareRoutes)
app.route('/api/apps', userAppRoutes)
app.route('/api/admin/apps', adminAppRoutes)
app.use('/api/client-apps', requireAuth)
app.use('/api/client-apps/*', requireAuth)
app.route('/api/client-apps', userClientAppRoutes)
app.route('/api/admin/client-apps', adminClientAppRoutes)
app.route('/api/tickets', userTicketRoutes)
app.route('/api/notices', noticeRoutes)
app.route('/api/kb', userKbRoutes)
app.route('/api/user/subscription', unifiedUserRoutes)
app.route('/api/admin', unifiedAdminRoutes)
app.route('/', unifiedPublicRoutes)

// Browser document navigations and generic GET/HEAD probes to the home
// routes receive the SPA shell. API and subscription requests keep their
// own response contracts.
app.notFound(async (c) => {
  const { pathname } = new URL(c.req.url)
  const accept = c.req.header('Accept') ?? ''
  const isApiPath = pathname === '/api' || pathname.startsWith('/api/')
  const isHomePath = pathname === '/' || pathname === '/home' || pathname === '/home/'
  const acceptsShell = accept.includes('text/html') || (isHomePath && (!accept || accept === '*/*'))
  if (
    (c.req.method === 'GET' || c.req.method === 'HEAD') &&
    !isApiPath &&
    !/^\/(?:sub|s)(?:\/|$)/u.test(pathname) &&
    acceptsShell
  ) {
    // The Assets binding canonicalizes /index.html to / before serving it.
    const shell = await c.env.ASSETS.fetch(new URL('/', c.req.url))
    if (shell.ok) {
      const headers = new Headers(shell.headers)
      // The Worker supplies CSP for this document, including the browser domain probe.
      // F14: set it explicitly from the served HTML — strict script-src 'self' for the
      // production build, a hash allowance only for the Vite dev preamble. The global
      // securityHeaders middleware only adds a CSP when the response has none.
      const html = await shell.text()
      headers.set('Content-Security-Policy', await shellContentSecurityPolicy(html))
      const publicAuthPage = /^\/(login|register)\/?$/u.test(pathname)
      const isIndexable = publicAuthPage && (await new PublicSiteConfigService(c.env.DB).get()).indexingEnabled
      headers.set('X-Robots-Tag', isIndexable ? 'index' : 'noindex')
      if (publicAuthPage) headers.set('Cache-Control', 'no-cache')
      headers.delete('content-length')
      return new Response(html, { status: shell.status, headers })
    }
  }
  return c.json({ error: { code: 'NOT_FOUND', message: '请求的资源不存在' } }, 404)
})

app.onError((error, c) => {
  if (error instanceof ApiError) {
    if (error.code === 'REDEMPTION_RATE_LIMITED' && error.details && typeof error.details === 'object'
      && 'retryAfter' in error.details) c.header('Retry-After', String(error.details.retryAfter))
    return c.json(
      { error: { code: error.code, message: error.message, details: error.details } },
      error.status,
    )
  }
  if (c.req.path.startsWith('/sub/')) {
    console.error(JSON.stringify({ event: 'subscription_request_error' }))
    return c.json({ error: { code: 'INTERNAL_ERROR', message: '服务器内部错误' } }, 500)
  }
  console.error(JSON.stringify({ event: 'request_error' }))
  return c.json({ error: { code: 'INTERNAL_ERROR', message: '服务器内部错误' } }, 500)
})
