import { createMiddleware } from 'hono/factory'
import { html } from 'hono/html'
import type { Context } from 'hono'
import { resolveSessionUser } from '../accounts/auth.js'
import type { AppEnv } from '../app-env.js'
import { isSubscriptionClassPath } from '../domains/host-gate.js'
import { DOMAIN_VERIFY_PATH } from '../domains/verification-contract.js'
import { activeMaintenanceMessage } from './settings-service.js'

const recoveryPaths = new Set([
  '/api/health', '/api/system/instance', DOMAIN_VERIFY_PATH,
  '/api/public/site', '/api/bootstrap', '/api/login', '/api/account/logout',
  '/api/password/forgot', '/api/password/reset', '/login', '/robots.txt',
])

export function maintenanceResponse(c: Context<AppEnv>, message: string, document = false) {
  c.header('Retry-After', '60')
  c.header('Cache-Control', 'private, no-store')
  if (document) {
    return c.html(html`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>站点维护</title><main><h1>站点维护</h1><p>${message}</p>
      <a href="/login">管理员登录</a></main></html>`, 503)
  }
  return c.json({ error: { code: 'MAINTENANCE_MODE', message } }, 503)
}

export const maintenanceGate = createMiddleware<AppEnv>(async (c, next) => {
  const path = c.req.path.replace(/\/$/u, '') || '/'
  const api = path === '/api' || path.startsWith('/api/')
  const document = !api && (c.req.method === 'GET' || c.req.method === 'HEAD')
    && (path === '/' || path === '/home' || (c.req.header('Accept') ?? '').includes('text/html'))
  if ((!api && !document) || recoveryPaths.has(path) || isSubscriptionClassPath(path)
    || path.startsWith('/api/admin/') || path.startsWith('/api/public/site/assets/')) return next()

  const message = await activeMaintenanceMessage(c.env.DB)
  if (message === null || (await resolveSessionUser(c))?.role === 'admin') return next()
  return maintenanceResponse(c, message, document)
})
