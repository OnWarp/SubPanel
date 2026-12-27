import { activeMaintenanceMessage } from '../site/settings-service.js'
import { maintenanceResponse } from '../site/maintenance.js'
import { recordActivity } from '../activity/events.js'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { apiError, ApiError } from '../platform/api-error.js'
import { safeRedirectTarget } from '../site/redirect.js'
import { hashToken, readCryptoMaterial } from '../platform/crypto.js'
import { userAnchorStatement } from '../db/ensure-users.js'
import { ACCOUNTS_D1_READY_KEY } from '../db/module-switch.js'
import { readJson } from '../platform/http.js'
import { resolveSessionUser } from './auth.js'
import { findUserByEmailNormalized, findUserById } from './d1-repository.js'
import { consumeVerificationStatement, issueVerificationCode, verifyPendingVerification } from './email-verification.js'
import { resolveMailConfig } from './email.js'
import { hashPassword, verifyPassword } from './password.js'
import {
  clearLoginFailures,
  countWindowHits,
  LOGIN_ACCOUNT_SOURCE_LIMIT,
  LOGIN_SOURCE_LIMIT,
  recordWindowHit,
  refundKvWindowHit,
  refundWindowHit,
  reserveKvWindowHit,
  reserveWindowHit,
  windowStartFor,
} from './rate-limit.js'
import { accountsUseD1, findAccountUserForLogin, hasAdminUser, readAccountsKv } from './repository.js'
import { batch } from '../db/db.js'
import { resetPasswordWithVerificationStatement } from './user-mutations.js'
import {
  emailInputSchema,
  passwordInputSchema,
  toPublicUser,
  usernameInputSchema,
} from './schema.js'
import { createSessionToken, setSessionCookie } from './session.js'

const setupInputSchema = z.strictObject({
  setupSecret: z.string().max(512),
  username: usernameInputSchema,
  password: passwordInputSchema,
})

// Login takes a single identifier (username or bound email). The legacy
// `username` field stays accepted and is treated as the same identifier.
const loginInputSchema = z
  .object({
    identifier: z.string().trim().min(1).max(320).optional(),
    username: z.string().trim().min(1).max(320).optional(),
    password: passwordInputSchema,
  })
  .refine(({ identifier, username }) => identifier !== undefined || username !== undefined, {
    message: 'identifier is required',
  })

export const publicAccountRoutes = new Hono<AppEnv>()

publicAccountRoutes.get('/bootstrap', async (c) => {
  // Every page load waits on this response before rendering anything, so it
  // must stay cheap: one admin-existence probe instead of reading and
  // validating the whole account snapshot (every user, password hashes
  // included) on every load. The session is resolved only once the system
  // is known to be initialized, exactly as before.
  const initialized = await hasAdminUser(c.env)
  const user = initialized ? await resolveSessionUser(c) : null
  return c.json({
    initialized,
    user: user ? toPublicUser(user) : null,
    ...(initialized ? { mailConfigured: (await resolveMailConfig()) !== null } : {}),
  })
})

publicAccountRoutes.post('/setup', async (c) => {
  const { DB: db, DATA: data, BOOTSTRAP_SECRET: secret } = c.env
  const alreadyInitialized = () => apiError(409, 'ALREADY_INITIALIZED', '系统已经完成初始化')
  if (await accountsUseD1(c.env) || await db.prepare('SELECT 1 FROM users LIMIT 1').first()
    || (await readAccountsKv(data)).users.length > 0) throw alreadyInitialized()

  const input = await readJson(c, setupInputSchema, 422, { includeValidationDetails: false })
  const forbidden = () => apiError(403, 'SETUP_FORBIDDEN', '初始化密钥无效')
  if (!secret || secret.length < 32) throw forbidden()
  const encoder = new TextEncoder()
  const [provided, expected] = await Promise.all([input.setupSecret, secret].map(value =>
    crypto.subtle.digest('SHA-256', encoder.encode(value))))
  if (!crypto.subtle.timingSafeEqual(provided, expected)) throw forbidden()
  await readCryptoMaterial(c.env.DATA)
  const now = new Date().toISOString()
  const admin = {
    id: 'usr_1',
    username: input.username,
    role: 'admin' as const,
    enabled: true,
    password: await hashPassword(input.password),
    sessionVersion: 0,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  }
  const results = await db.batch([
    db.prepare(`INSERT INTO users (
      id, username, role, enabled, password_algorithm, password_iterations,
      password_salt, password_hash, session_version, created_at, updated_at
    ) SELECT ?, ?, 'admin', 1, ?, ?, ?, ?, 0, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM users)
        AND NOT EXISTS (SELECT 1 FROM system_settings WHERE key=?)`)
      .bind(admin.id, admin.username, admin.password.algorithm, admin.password.iterations,
        admin.password.salt, admin.password.hash, now, now, ACCOUNTS_D1_READY_KEY),
    db.prepare(`INSERT INTO system_settings(key,value,updated_at)
      SELECT ?, 'true', ? WHERE changes()=1
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`)
      .bind(ACCOUNTS_D1_READY_KEY, now),
  ])
  if (!results[0].meta.changes) throw alreadyInitialized()
  return c.json({ user: toPublicUser(admin) }, 201)
})

publicAccountRoutes.post('/login', async (c) => {
  const input = await readJson(c, loginInputSchema)
  const identifier = (input.identifier ?? input.username) as string
  const db = c.env.DB
  const [identifierKey, sourceKey] = await Promise.all([
    hashToken(`login_account:${identifier.trim().toLowerCase()}`),
    hashToken(`login_source:${c.req.header('cf-connecting-ip') ?? 'unknown'}`),
  ])
  const nowSeconds = Math.floor(Date.now() / 1_000)
  // F10: the attempt quota is reserved atomically before the password hash
  // runs, so concurrent guesses cannot all pass the read-then-write window.
  // In D1 mode a missing rate_limits table is a monitorable temporary
  // failure instead of a silent fail-open; KV mode keeps no login limiter.
  const d1 = await accountsUseD1(c.env)
  const sourceStart = windowStartFor(nowSeconds, LOGIN_SOURCE_LIMIT.windowSeconds)
  const pairStart = windowStartFor(nowSeconds, LOGIN_ACCOUNT_SOURCE_LIMIT.windowSeconds)
  // N03: the source bucket is reserved FIRST. A source that is already over
  // its cap is rejected without charging any account bucket, so an exhausted
  // attacker source can no longer burn the target account's quota.
  if (d1) {
    if (!await reserveWindowHit(db, LOGIN_SOURCE_LIMIT.bucket, sourceKey, sourceStart,
      sourceStart + LOGIN_SOURCE_LIMIT.windowSeconds, LOGIN_SOURCE_LIMIT.limit, { strict: true })) {
      throw apiError(429, 'TOO_MANY_ATTEMPTS', '登录尝试过于频繁，请稍后再试')
    }
  } else if (!await reserveKvWindowHit(c.env.DATA, LOGIN_SOURCE_LIMIT.bucket, sourceKey, nowSeconds,
    LOGIN_SOURCE_LIMIT.windowSeconds, LOGIN_SOURCE_LIMIT.limit)) {
    throw apiError(429, 'TOO_MANY_ATTEMPTS', '登录尝试过于频繁，请稍后再试')
  }

  const user = await findAccountUserForLogin(c.env, identifier)
  // N03: the per-account hard lock is replaced by a per (account, source)
  // pair quota. The account side uses the stable user id when the identifier
  // resolved, so username and email logins share one pair budget; a leaked
  // identifier alone can no longer lock the account for every source, while
  // one source still gets at most LOGIN_ACCOUNT_SOURCE_LIMIT guesses per
  // account per window (same per-source strength as before).
  const accountKey = await hashToken(user ? `login_account_id:${user.id}` : `login_account:${identifier.trim().toLowerCase()}`)
  const pairKey = await hashToken(`login_pair:${accountKey}:${sourceKey}`)
  if (d1) {
    if (!await reserveWindowHit(db, LOGIN_ACCOUNT_SOURCE_LIMIT.bucket, pairKey, pairStart,
      pairStart + LOGIN_ACCOUNT_SOURCE_LIMIT.windowSeconds, LOGIN_ACCOUNT_SOURCE_LIMIT.limit, { strict: true })) {
      throw apiError(429, 'TOO_MANY_ATTEMPTS', '登录尝试过于频繁，请稍后再试')
    }
  } else if (!await reserveKvWindowHit(c.env.DATA, LOGIN_ACCOUNT_SOURCE_LIMIT.bucket, pairKey, nowSeconds,
    LOGIN_ACCOUNT_SOURCE_LIMIT.windowSeconds, LOGIN_ACCOUNT_SOURCE_LIMIT.limit)) {
    throw apiError(429, 'TOO_MANY_ATTEMPTS', '登录尝试过于频繁，请稍后再试')
  }
  let valid = false
  if (!user) {
    await hashPassword(input.password)
  } else {
    valid = (await verifyPassword(input.password, user.password)) && user.enabled
  }
  if (!valid) {
    console.warn(JSON.stringify({ event: 'security.login_failed', actorType: 'anonymous', count: 1 }))
    throw apiError(401, 'INVALID_CREDENTIALS', '用户名或密码错误')
  }
  if (!user) throw apiError(401, 'INVALID_CREDENTIALS', '用户名或密码错误')
  if (d1) {
    // The reservation was only a placeholder: successful attempts do not
    // count against the failure quotas, so refund them.
    await refundWindowHit(db, LOGIN_SOURCE_LIMIT.bucket, sourceKey, sourceStart)
    await refundWindowHit(db, LOGIN_ACCOUNT_SOURCE_LIMIT.bucket, pairKey, pairStart)
  } else {
    await refundKvWindowHit(c.env.DATA, LOGIN_SOURCE_LIMIT.bucket, sourceKey, nowSeconds, LOGIN_SOURCE_LIMIT.windowSeconds)
    await refundKvWindowHit(c.env.DATA, LOGIN_ACCOUNT_SOURCE_LIMIT.bucket, pairKey, nowSeconds, LOGIN_ACCOUNT_SOURCE_LIMIT.windowSeconds)
  }

  if (user.role !== 'admin') {
    const message = await activeMaintenanceMessage(c.env.DB)
    if (message !== null) return maintenanceResponse(c, message)
  }

  await clearLoginFailures(c.env.DB, identifierKey)
  const material = await readCryptoMaterial(c.env.DATA)
  const token = await createSessionToken(user, material.sessionKey)
  const updateLogin = db.prepare('UPDATE users SET last_login_at=? WHERE id=?').bind(new Date().toISOString(), user.id)
  if (await accountsUseD1(c.env)) await updateLogin.run()
  else await db.batch([userAnchorStatement(db, user), updateLogin])
  setSessionCookie(c, token)
  recordActivity(c, { type: user.role === 'admin' ? 'admin.login' : 'user.login',
    subjectUserId: user.id, actorId: user.id, actorType: user.role })
  return c.json({ user: toPublicUser(user) })
})

const forgotPasswordSchema = z.object({ email: emailInputSchema })
const resetPasswordSchema = z.object({
  email: emailInputSchema,
  code: z.string().regex(/^\d{6}$/),
  newPassword: passwordInputSchema,
})

// Password recovery (batch 5). Codes come from the unified verification
// service with purpose 'reset_password'. Forgot never reveals whether the
// mailbox is registered: unknown or unbound addresses get the same success
// response and no code is issued. Rate limits ride on the shared
// rate_limits windows: a per-source cap that still answers 429, and a
// per-mailbox cap that silently skips sending.
const FORGOT_SOURCE_LIMIT = { bucket: 'password_forgot_source', limit: 20, windowSeconds: 60 * 60 } as const
const FORGOT_EMAIL_LIMIT = { bucket: 'password_forgot_email', limit: 5, windowSeconds: 60 * 60 } as const

publicAccountRoutes.post('/password/forgot', async (c) => {
  const input = await readJson(c, forgotPasswordSchema)
  if (await accountsUseD1(c.env)) {
    const db = c.env.DB
    const nowSeconds = Math.floor(Date.now() / 1_000)
    const sourceKey = c.req.header('cf-connecting-ip') ?? 'unknown'
    const sourceStart = windowStartFor(nowSeconds, FORGOT_SOURCE_LIMIT.windowSeconds)
    if (
      (await countWindowHits(db, FORGOT_SOURCE_LIMIT.bucket, sourceKey, sourceStart)) >= FORGOT_SOURCE_LIMIT.limit
    ) {
      throw apiError(429, 'TOO_MANY_ATTEMPTS', '请求过于频繁，请稍后再试')
    }
    await recordWindowHit(
      db,
      FORGOT_SOURCE_LIMIT.bucket,
      sourceKey,
      sourceStart,
      sourceStart + FORGOT_SOURCE_LIMIT.windowSeconds,
    )

    const user = await findUserByEmailNormalized(db, input.email)
    if (user && user.emailVerifiedAt) {
      const emailStart = windowStartFor(nowSeconds, FORGOT_EMAIL_LIMIT.windowSeconds)
      if ((await countWindowHits(db, FORGOT_EMAIL_LIMIT.bucket, input.email, emailStart)) < FORGOT_EMAIL_LIMIT.limit) {
        try {
          await issueVerificationCode(db, { email: input.email, purpose: 'reset_password', userId: user.id })
          await recordWindowHit(
            db,
            FORGOT_EMAIL_LIMIT.bucket,
            input.email,
            emailStart,
            emailStart + FORGOT_EMAIL_LIMIT.windowSeconds,
          )
        } catch (error) {
          // A still-valid code was issued less than a minute ago; swallow
          // the cooldown so the response cannot confirm the mailbox exists.
          if (!(error instanceof ApiError && error.code === 'CODE_TOO_SOON')) throw error
        }
      }
    }
  }
  return c.json({ ok: true })
})

publicAccountRoutes.post('/password/reset', async (c) => {
  const input = await readJson(c, resetPasswordSchema)
  if (!(await accountsUseD1(c.env))) throw apiError(409, 'PASSWORD_RESET_UNAVAILABLE', '密码重置暂不可用')
  const db = c.env.DB
  // F06: verify without consuming, then consume the exact verified row and
  // change the password in ONE atomic batch. The password update is
  // conditioned on that row's consumption inside the same transaction, so two
  // concurrent requests holding the same code cannot both succeed.
  const result = await verifyPendingVerification(db, { email: input.email, purpose: 'reset_password', code: input.code })
  if (!result.ok) {
    if (result.reason === 'expired') throw apiError(410, 'CODE_EXPIRED', '验证码已过期')
    if (result.reason === 'locked') throw apiError(429, 'TOO_MANY_ATTEMPTS', '验证码尝试次数过多，请重新获取')
    throw apiError(401, 'INVALID_CODE', '验证码错误')
  }
  const verification = result.verification
  if (verification.userId === null) throw apiError(401, 'INVALID_CODE', '验证码错误')
  const current = await findUserById(db, verification.userId)
  if (!current || current.deletedAt) throw apiError(401, 'INVALID_CODE', '验证码错误')
  // F06: hash first, then capture the clock, so the submit-time expiry check
  // in the batch cannot run on a timestamp taken before the PBKDF2 work.
  const password = await hashPassword(input.newPassword)
  const now = new Date().toISOString()
  const results = await batch(db, [
    consumeVerificationStatement(db, verification.id, now),
    resetPasswordWithVerificationStatement(db, {
      userId: current.id,
      expectedSessionVersion: current.sessionVersion,
      password,
      now,
      verificationId: verification.id,
      consumedAt: now,
      emailNormalized: verification.emailNormalized,
    }),
  ])
  const passwordResult = results[1]
  if (passwordResult.meta.changes !== 1) {
    if (results[0].meta.changes !== 1) throw apiError(401, 'INVALID_CODE', '验证码错误')
    throw apiError(409, 'VERSION_CONFLICT', '账户状态已变化，请重试')
  }
  await clearLoginFailures(db, current.username)
  await clearLoginFailures(db, input.email)
  return c.json({ ok: true })
})

// Legacy redemption no longer creates accounts. All links use /api/register.
publicAccountRoutes.get('/invites/:token', (c) => {
  const target = safeRedirectTarget(`/register?inviteCode=${encodeURIComponent(c.req.param('token'))}`)
  if (!target) throw apiError(400, 'REDIRECT_REJECTED', '跳转目标无效')
  return c.redirect(target, 302)
})
publicAccountRoutes.post('/invites/:token', () => {
  throw apiError(410, 'USE_REGISTRATION', '请通过邀请链接进入注册页面，填写用户名、密码与邮箱')
})
