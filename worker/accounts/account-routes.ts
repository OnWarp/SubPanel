import { Hono } from 'hono'
import { z } from 'zod'
import type { Context } from 'hono'
import type { AppEnv } from '../app-env.js'
import { apiError } from '../platform/api-error.js'
import { requestActivity } from '../activity/events.js'
import { readSessionClient, emptySessionClient, type SessionClient } from './session-client.js'
import { readCryptoMaterial } from '../platform/crypto.js'
import { userAnchorStatement } from '../db/ensure-users.js'
import { readJson } from '../platform/http.js'
import { resolveAvatar } from './avatar.js'
import { confirmEmailBind, requestEmailBind } from './email-binding.js'
import { confirmEmailChange, requestEmailChange } from './email-change.js'
import { hashPassword, verifyPassword } from './password.js'
import { accountsUseD1, findAccountUserById } from './repository.js'
import { bumpUserSessionVersionRow, updateUserPasswordRow } from './user-mutations.js'
import {
  clearSessionCookie,
  createSessionToken,
  readSessionCookie,
  revokeSessionRecord,
  setSessionCookie,
  verifySessionToken,
} from './session.js'
import { emailInputSchema, passwordInputSchema, toPublicAccountUser, toPublicUser, usernameInputSchema } from './schema.js'

import { canChangeUsername } from './permissions.js'
import { displayNameSchema, readProfileFields, updateD1Profile } from './profiles.js'

const selfProfileSchema = z.strictObject({
  display_name: displayNameSchema.optional(),
  username: z.unknown().optional(),
})

const passwordChangeSchema = z
  .object({
    currentPassword: passwordInputSchema,
    newPassword: passwordInputSchema,
  })
  .refine(({ currentPassword, newPassword }) => currentPassword !== newPassword, {
    message: '新密码不能与当前密码相同',
    path: ['newPassword'],
  })

export const accountRoutes = new Hono<AppEnv>()

accountRoutes.get('/', (c) => c.json({ user: c.get('principal') }))

accountRoutes.post('/password', async (c) => {
  const input = await readJson(c, passwordChangeSchema)
  if (!await accountsUseD1(c.env)) throw apiError(409, 'ACCOUNTS_MIGRATION_REQUIRED', '账户数据迁移完成后才能修改密码')
  const principal = c.get('principal')
  const current = await findAccountUserById(c.env, principal.id)
  if (!current) throw apiError(401, 'AUTH_REQUIRED', '请先登录')
  if (!(await verifyPassword(input.currentPassword, current.password))) {
    throw apiError(401, 'INVALID_PASSWORD', '当前密码错误')
  }

  // F01: single-row conditional update pinned to the session version carried
  // by the authenticated principal; the version is incremented inside SQL.
  const now = new Date().toISOString()
  const result = await updateUserPasswordRow(c.env.DB, {
    userId: current.id,
    expectedSessionVersion: principal.sessionVersion,
    password: await hashPassword(input.newPassword),
    now,
    requireEnabled: true,
  })
  if (!result.meta.changes) throw apiError(409, 'VERSION_CONFLICT', '会话已失效，请重新登录')
  const user = await findAccountUserById(c.env, current.id)
  if (!user) throw apiError(401, 'AUTH_REQUIRED', '请先登录')
  const material = await readCryptoMaterial(c.env.DATA)
  setSessionCookie(c, await createSessionToken(user, material.sessionKey, {
    db: c.env.DB, client: readSessionClient(c.req.raw, requestActivity(c).ip),
  }))
  return c.json({ user: toPublicUser(user) })
})

accountRoutes.post('/logout', async (c) => {
  // F13: record the session id server-side so a copied cookie is revoked
  // immediately; clearing the cookie alone is not authoritative. A failed
  // revocation write is reported as an explicit error instead of a silent
  // success — the session may still be alive server-side, so the caller must
  // know the logout did not fully take effect.
  const token = readSessionCookie(c)
  if (token) {
    const material = await readCryptoMaterial(c.env.DATA)
    const payload = await verifySessionToken(token, material.sessionKey)
    if (payload) {
      try {
        await revokeSessionRecord(c.env.DB, payload, new Date().toISOString())
      } catch {
        console.warn(JSON.stringify({ event: 'session_revoke_failed' }))
        throw apiError(500, 'SESSION_REVOKE_FAILED', '退出状态保存失败，请重试')
      }
    }
  }
  clearSessionCookie(c)
  return c.json({ ok: true })
})

const bindEmailSchema = z.object({ email: emailInputSchema, currentPassword: passwordInputSchema })
const changeEmailSchema = bindEmailSchema
const confirmBindSchema = z.object({ code: z.string().regex(/^\d{6}$/), currentPassword: passwordInputSchema })

// N04: both steps of a first-time bind require a recent re-authentication
// (the current password), the same condition the change-email flow already
// uses. Password re-auth keeps an admin without a bound email (e.g. the
// initial usr_1) able to bind instead of locking her out.
async function reauthenticate(c: Context<AppEnv>, input: { currentPassword: string }) {
  const user = await findAccountUserById(c.env, c.get('principal').id)
  if (!user) throw apiError(401, 'AUTH_REQUIRED', '请先登录')
  if (user.sessionVersion !== c.get('principal').sessionVersion) throw apiError(401, 'AUTH_REQUIRED', '请先登录')
  if (!(await verifyPassword(input.currentPassword, user.password))) {
    throw apiError(401, 'INVALID_PASSWORD', '当前密码错误')
  }
  return user
}

accountRoutes.post('/email/bind', async (c) => {
  const input = await readJson(c, bindEmailSchema)
  const user = await reauthenticate(c, input)
  const result = await requestEmailBind(c.env, user, input.email)
  return c.json(result)
})

accountRoutes.post('/email/bind/confirm', async (c) => {
  const input = await readJson(c, confirmBindSchema)
  const user = await reauthenticate(c, input)
  const updated = await confirmEmailBind(c.env, user, input.code)
  return c.json({ user: toPublicAccountUser(updated) })
})

async function accountProfile(c: Context<AppEnv>) {
  const user = await findAccountUserById(c.env, c.get('principal').id)
  if (!user) throw apiError(401, 'AUTH_REQUIRED', '请先登录')
  const material = await readCryptoMaterial(c.env.DATA)
  const token = readSessionCookie(c)
  const payload = token ? await verifySessionToken(token, material.sessionKey) : null
  const { display_name, last_login_at } = await readProfileFields(c.env.DB, user.id)
  return c.json({
    user: { ...toPublicAccountUser(user), display_name, last_login_at },
    canChangeUsername: await accountsUseD1(c.env) && await canChangeUsername(c.env.DB, user.id),
    emailBound: user.email !== null,
    avatar: resolveAvatar(user),
    session: payload
      ? {
          issuedAt: new Date(payload.issuedAt * 1_000).toISOString(),
          expiresAt: new Date(payload.expiresAt * 1_000).toISOString(),
        }
      : null,
  })
}

accountRoutes.get('/profile', accountProfile)

accountRoutes.patch('/profile', async (c) => {
  const input = await readJson(c, selfProfileSchema, 400)
  if (input.username === undefined && input.display_name === undefined) {
    throw apiError(400, 'EMPTY_UPDATE', '没有可更新的字段')
  }
  const userId = c.get('principal').id
  const d1 = await accountsUseD1(c.env)
  let username: string | undefined
  if (input.username !== undefined) {
    if (!d1 || !await canChangeUsername(c.env.DB, userId)) {
      throw apiError(403, 'USERNAME_CHANGE_FORBIDDEN', '没有修改用户名的权限')
    }
    const parsed = usernameInputSchema.safeParse(input.username)
    if (!parsed.success) throw apiError(400, 'INVALID_USERNAME', '用户名须为 3–32 个字母、数字、点、下划线或连字符')
    username = parsed.data
  }
  if (!d1) {
    const user = await findAccountUserById(c.env, userId)
    if (!user) throw apiError(401, 'AUTH_REQUIRED', '请先登录')
    await userAnchorStatement(c.env.DB, user).run()
  }
  await updateD1Profile(c.env.DB, userId, userId, { username, display_name: input.display_name }, d1)
  return accountProfile(c)
})

async function requireAdminSession(c: Context<AppEnv>) {
  const principal = c.get('principal')
  if (principal.role !== 'admin') throw apiError(403, 'ADMIN_REQUIRED', '需要管理员权限')
  const material = await readCryptoMaterial(c.env.DATA)
  const token = readSessionCookie(c)
  const session = token && await verifySessionToken(token, material.sessionKey)
  if (!session || session.subject !== principal.id) throw apiError(401, 'AUTH_REQUIRED', '请先登录')
  return session
}

type SessionRow = SessionClient & { id: string; issued_at: number; expires_at: number; last_active_at: number | null }

accountRoutes.get('/sessions', async c => {
  const session = await requireAdminSession(c)
  const { results } = await c.env.DB.prepare(`SELECT s.id, s.issued_at, s.expires_at, s.last_active_at,
    s.device, s.browser, s.os, s.ip, s.country, s.city FROM admin_sessions s
    WHERE s.user_id=? AND s.session_version=? AND s.expires_at>?
    AND NOT EXISTS (SELECT 1 FROM revoked_sessions r WHERE r.session_id=s.id)
    ORDER BY coalesce(s.last_active_at, s.issued_at) DESC, s.id DESC`)
    .bind(session.subject, session.sessionVersion, Math.floor(Date.now() / 1000)).all<SessionRow>()
  const serialize = ({ issued_at, expires_at, last_active_at, id, ...client }: SessionRow) => ({
    ...client, id: id === session.sid ? null : id,
    current: id === session.sid,
    issuedAt: new Date(issued_at * 1000).toISOString(),
    expiresAt: new Date(expires_at * 1000).toISOString(),
    lastActiveAt: last_active_at === null ? null : new Date(last_active_at * 1000).toISOString(),
  })
  const current = results.find(row => row.id === session.sid) ?? {
    ...emptySessionClient, id: session.sid, issued_at: session.issuedAt,
    expires_at: session.expiresAt, last_active_at: null,
  }
  return c.json({ sessions: [serialize(current), ...results.filter(row => row.id !== session.sid).map(serialize)] })
})

accountRoutes.post('/sessions/revoke-others', async c => {
  const session = await requireAdminSession(c)
  const user = await findAccountUserById(c.env, session.subject)
  if (!user || user.sessionVersion !== session.sessionVersion) throw apiError(401, 'AUTH_REQUIRED', '请先登录')
  if (!await accountsUseD1(c.env)) throw apiError(409, 'ACCOUNTS_MIGRATION_REQUIRED', '账户数据迁移完成后才能撤销其他会话')

  // Version rotation also invalidates cookies issued before session rows existed.
  const material = await readCryptoMaterial(c.env.DATA)
  const client = readSessionClient(c.req.raw, requestActivity(c).ip)
  setSessionCookie(c, await createSessionToken({ ...user, sessionVersion: user.sessionVersion + 1 },
    material.sessionKey, { db: c.env.DB, client, rotateFromVersion: session.sessionVersion }))
  return c.json({ ok: true })
})

accountRoutes.delete('/sessions/:id', async c => {
  const session = await requireAdminSession(c)
  const id = c.req.param('id')
  if (!z.uuid().safeParse(id).success || id === session.sid) {
    throw apiError(404, 'SESSION_NOT_FOUND', '未找到可撤销的会话')
  }
  const now = Date.now()
  const result = await c.env.DB.prepare(`INSERT OR IGNORE INTO revoked_sessions (session_id, user_id, revoked_at, expires_at)
    SELECT s.id, s.user_id, ?, strftime('%Y-%m-%dT%H:%M:%fZ', s.expires_at, 'unixepoch') FROM admin_sessions s
    JOIN users u ON u.id=s.user_id AND u.session_version=s.session_version
    WHERE s.user_id=? AND s.session_version=? AND s.id=? AND s.expires_at>?`)
    .bind(new Date(now).toISOString(), session.subject, session.sessionVersion, id, Math.floor(now / 1000)).run()
  if (!result.meta.changes) throw apiError(404, 'SESSION_NOT_FOUND', '未找到可撤销的会话')
  return c.json({ ok: true })
})

accountRoutes.get('/login-history', async c => {
  const session = await requireAdminSession(c)
  const cutoff = Date.now() - 30 * 86_400_000
  const { results } = await c.env.DB.prepare(`
    SELECT id, occurred_at, result, device, browser, os, ip, country, city
      FROM admin_login_history WHERE user_id=? AND occurred_at>=?
    UNION ALL
    SELECT e.id, e.occurred_at, 'success', NULL, NULL, NULL, NULL, NULL, NULL FROM activity_events e
      WHERE e.subject_user_id=? AND e.actor_id=? AND e.type='admin.login' AND e.outcome='success'
        AND e.occurred_at>=? AND NOT EXISTS (SELECT 1 FROM admin_login_history h WHERE h.id=e.id)
    ORDER BY occurred_at DESC, id DESC LIMIT 20`)
    .bind(session.subject, cutoff, session.subject, session.subject, cutoff)
    .all<SessionClient & { id: string; occurred_at: number; result: string }>()
  return c.json({ logins: results.map(({ occurred_at, ...record }) => ({
    ...record, occurredAt: new Date(occurred_at).toISOString(),
  })) })
})

accountRoutes.post('/logout-all', async (c) => {
  if (!await accountsUseD1(c.env)) throw apiError(409, 'ACCOUNTS_MIGRATION_REQUIRED', '账户数据迁移完成后才能注销全部会话')
  const principal = c.get('principal')
  const now = new Date().toISOString()
  const result = await bumpUserSessionVersionRow(c.env.DB, {
    userId: principal.id,
    expectedSessionVersion: principal.sessionVersion,
    now,
    requireEnabled: true,
  })
  if (!result.meta.changes) throw apiError(409, 'VERSION_CONFLICT', '会话已失效，请重新登录')
  clearSessionCookie(c)
  return c.json({ ok: true })
})

accountRoutes.post('/email/change', async (c) => {
  const input = await readJson(c, changeEmailSchema)
  const user = await reauthenticate(c, input)
  const result = await requestEmailChange(c.env, user, input.email)
  return c.json(result)
})

accountRoutes.post('/email/change/confirm', async (c) => {
  const input = await readJson(c, confirmBindSchema.extend({ currentPassword: passwordInputSchema }))
  const user = await reauthenticate(c, input)
  const updated = await confirmEmailChange(c.env, user, input.code)
  const material = await readCryptoMaterial(c.env.DATA)
  setSessionCookie(c, await createSessionToken(updated, material.sessionKey, {
    db: c.env.DB, client: readSessionClient(c.req.raw, requestActivity(c).ip),
  }))
  return c.json({ user: toPublicAccountUser(updated) })
})
