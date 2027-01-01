import type { Context, MiddlewareHandler } from 'hono'
import type { AppEnv, Principal } from '../app-env.js'
import { apiError } from '../platform/api-error.js'
import { readCryptoMaterial } from '../platform/crypto.js'
import { findAccountUserById } from './repository.js'
import { readSessionCookie, sessionRevoked, touchAdminSession, verifySessionToken } from './session.js'
import type { User } from './schema.js'

export async function resolveSessionUser(c: Context<AppEnv>): Promise<User | null> {
  const token = readSessionCookie(c)
  if (!token) return null
  const material = await readCryptoMaterial(c.env.DATA)
  const payload = await verifySessionToken(token, material.sessionKey)
  if (!payload) return null

  // Sessions are stateless HMAC tokens; the only stored session state is the
  // user's sessionVersion (plus enabled/role), which follows the accounts
  // repository switch like every other account read.
  const user = await findAccountUserById(c.env, payload.subject)
  if (!user || !user.enabled || user.deletedAt) return null
  if (user.role !== payload.role || user.sessionVersion !== payload.sessionVersion) return null
  // F13: a session id revoked server-side (single-device logout) is dead even
  // while the HMAC signature and the account-level version are still valid.
  // The lookup fails closed: a query error rejects the session (transient
  // false positive, holder re-logs in) instead of letting a revoked cookie
  // through.
  if (await sessionRevoked(c.env.DB, payload.sid)) return null
  if (user.role === 'admin') {
    const activity = touchAdminSession(c.env.DB, payload).catch(() => console.warn('admin_session_touch_failed'))
    try {
      c.executionCtx.waitUntil(activity)
    } catch {
      await activity
    }
  }
  return user
}

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = await resolveSessionUser(c)
  if (!user) throw apiError(401, 'AUTH_REQUIRED', '请先登录')
  const principal: Principal = {
    id: user.id,
    username: user.username,
    role: user.role,
    sessionVersion: user.sessionVersion,
  }
  c.set('principal', principal)
  await next()
}

export function adminGuard(code: 'ADMIN_REQUIRED' | 'FORBIDDEN' = 'ADMIN_REQUIRED'): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.get('principal').role !== 'admin') throw apiError(403, code, '需要管理员权限')
    await next()
  }
}

export const requireAdmin = adminGuard()
