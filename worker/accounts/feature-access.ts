import type { Context } from 'hono'
import { routePath } from 'hono/route'
import { logAudit } from '../admin/audit.js'
import type { AppEnv } from '../app-env.js'
import { apiError } from '../platform/api-error.js'
import { hasEffectivePermission } from './permissions.js'

type FeaturePermission = 'share.create' | 'knowledge.read' | 'app.download'

export async function allowsFeature(c: Context<AppEnv>, permissionKey: FeaturePermission): Promise<boolean> {
  c.header('Cache-Control', 'private, no-store')
  const actor = c.get('principal')
  if (actor.role === 'admin') return true

  if (await hasEffectivePermission(c.env.DB, actor.id, permissionKey)) return true

  try {
    await logAudit(c.env.DB, actor.id, 'permission.denied', 'users', actor.id, {
      permissionKey, method: c.req.method, route: routePath(c), result: 'deny',
    })
  } catch {
    // An audit write failure must not change the denial response.
  }
  return false
}

export async function requireFeature(c: Context<AppEnv>, permissionKey: FeaturePermission): Promise<void> {
  if (!await allowsFeature(c, permissionKey)) throw apiError(403, 'FORBIDDEN', '无权执行此操作')
}
