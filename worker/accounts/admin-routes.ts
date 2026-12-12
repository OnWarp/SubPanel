import { mailTestCreate } from './mail-test-action.js'
import { readUserDetail, searchUsers, listUserPermissions, recycleUser, restoreUser, updateUser, updateUserEmail, updateUserRole, updateUserEnabled, updateUserPermissions, usersPassword, usersResetPassword } from './admin-actions.js'
import type { AdminAction } from '../admin/actions/registry.js'
import { stagePasswordMaterial } from './password-material.js'
import { adminUserUpdateSchema } from './admin-service.js'
import { executeWebAction } from '../admin/actions/web.js'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { apiError } from '../platform/api-error.js'
import { invitesCreate, invitesDelete, invitesList } from './registration-actions.js'
import { readJson } from '../platform/http.js'
import type { MailSendResult } from './email.js'
import { accountsUseD1, findAccountUserById } from './repository.js'
import { hasOtherActiveAdmin } from './user-mutations.js'
import { batch } from '../db/db.js'
import { planBatchAborted, requireInBatch } from '../plans/service.js'
import { preparePurgeUserFromD1 } from './d1-repository.js'
import {
  emailInputSchema,
  passwordInputSchema,
  roleSchema,
} from './schema.js'
import { scrubKvDelivery, scrubKvShares } from './purge-cleanup.js'
import { permissionUpdateSchema } from './permissions.js'

const resetPasswordSchema = z.object({ newPassword: passwordInputSchema })

export const adminAccountRoutes = new Hono<AppEnv>()

adminAccountRoutes.get('/users', async c => {
  let body: unknown
  await executeWebAction(c, searchUsers, {}, undefined, value => { body = value }, undefined, c.req.query())
  return c.json(body)
})

adminAccountRoutes.get('/users/:id', async c => {
  let body: unknown
  const userId = c.req.param('id')
  await executeWebAction(c, readUserDetail, { userId: userId.slice(0, 512) }, undefined, value => { body = value }, undefined, userId)
  return c.json(body)
})

// N01: the combined endpoint dispatches each field group to the action that
// owns its permission. Web administrators hold a global grant and keep the
// full form; MCP grants are limited to the permissions they actually hold.
adminAccountRoutes.patch('/users/:id', async (c) => {
  const input = await readJson(c, adminUserUpdateSchema)
  const userId = c.req.param('id')
  const steps: [AdminAction, Record<string, unknown>][] = []
  if (input.enabled !== undefined) steps.push([updateUserEnabled, { enabled: input.enabled }])
  if (input.role !== undefined) steps.push([updateUserRole, { role: input.role }])
  if (input.email !== undefined) steps.push([updateUserEmail, { email: input.email }])
  const profile: Record<string, unknown> = {}
  for (const key of ['username', 'display_name', 'admin_note'] as const) {
    if (input[key] !== undefined) profile[key] = input[key]
  }
  if (Object.keys(profile).length) steps.push([updateUser, profile])
  if (!steps.length) throw apiError(400, 'EMPTY_UPDATE', '没有可更新的字段')
  let result: unknown
  for (const [action, fields] of steps) {
    result = await executeWebAction(c, action, { userId, ...fields })
  }
  return c.json(result)
})

adminAccountRoutes.patch('/users/:id/enabled', async (c) => {
  const input = await readJson(c, z.strictObject({ enabled: z.boolean() }))
  return c.json(await executeWebAction(c, updateUserEnabled, { userId: c.req.param('id'), ...input }))
})

adminAccountRoutes.patch('/users/:id/role', async (c) => {
  const input = await readJson(c, z.strictObject({ role: roleSchema }))
  return c.json(await executeWebAction(c, updateUserRole, { userId: c.req.param('id'), ...input }))
})

adminAccountRoutes.patch('/users/:id/email', async (c) => {
  const input = await readJson(c, z.strictObject({ email: emailInputSchema }))
  return c.json(await executeWebAction(c, updateUserEmail, { userId: c.req.param('id'), ...input }))
})

adminAccountRoutes.get('/users/:id/permissions', async (c) => {
  return c.json(await executeWebAction(c, listUserPermissions, { userId: c.req.param('id') }))
})

adminAccountRoutes.patch('/users/:id/permissions', async (c) => {
  const input = await readJson(c, permissionUpdateSchema, 400)
  return c.json(await executeWebAction(c, updateUserPermissions, { userId: c.req.param('id'), ...input }))
})

adminAccountRoutes.post('/users/:id/password', async (c) => {
  const input = await readJson(c, resetPasswordSchema)
  const userId = c.req.param('id')
  const staged = await stagePasswordMaterial(c.env, { password: input.newPassword, userId, actionId: 'users_password' })
  const result = await executeWebAction(c, usersPassword, { userId, passwordRef: staged.passwordRef, passwordHash: staged.passwordHash })
  return c.json({ user: result.user })
})

// Batch 8 endpoint: same guard rails as /password, but the freshly set
// password is returned once as a temporary password so the administrator
// can hand it to the user (the invite-link reveal follows the same rule).
adminAccountRoutes.post('/users/:id/reset-password', async (c) => {
  const input = await readJson(c, resetPasswordSchema)
  const userId = c.req.param('id')
  const staged = await stagePasswordMaterial(c.env, { password: input.newPassword, userId, actionId: 'users_reset_password' })
  const result = await executeWebAction(c, usersResetPassword, { userId, passwordRef: staged.passwordRef, passwordHash: staged.passwordHash })
  return c.json({ user: result.user, temporaryPassword: input.newPassword })
})

adminAccountRoutes.delete('/users/:id', async (c) => {
  return c.json(await executeWebAction(c, recycleUser, { userId: c.req.param('id') }))
})

adminAccountRoutes.post('/users/:id/restore', async (c) => {
  return c.json(await executeWebAction(c, restoreUser, { userId: c.req.param('id') }))
})

adminAccountRoutes.post('/users/:id/purge', async (c) => {
  // F01/F02: purge is a D1 row delete (no whole-snapshot write), and the last
  // active administrator is protected inside the same batch.
  if (!await accountsUseD1(c.env)) throw apiError(409, 'ACCOUNTS_MIGRATION_REQUIRED', '账户数据迁移完成后才能永久删除')
  const target = await findAccountUserById(c.env, c.req.param('id'))
  if (!target) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
  if (!target.deletedAt) throw apiError(409, 'USER_NOT_DELETED', '请先将用户移入回收站，再执行永久删除')
  if (target.role === 'admin' && !await hasOtherActiveAdmin(c.env.DB, target.id)) {
    throw apiError(409, 'LAST_ADMIN', '不能永久删除最后一个管理员')
  }
  const retained = await c.env.DB.prepare(`SELECT 1 WHERE
    EXISTS (SELECT 1 FROM user_subscription_shares WHERE user_id=?)`).bind(target.id).first()
  if (retained) throw apiError(409, 'USER_SUBSCRIPTION_HISTORY_RETAINED', '订阅历史需要保留，用户将留在回收站')
  const now = new Date().toISOString()
  const userId = target.id
  try {
    await batch(c.env.DB, [
      requireInBatch(c.env.DB, `NOT EXISTS (SELECT 1 FROM users WHERE id = ? AND role = 'admin' AND NOT EXISTS (
        SELECT 1 FROM users other
        WHERE other.id <> users.id AND other.role = 'admin' AND other.enabled = 1 AND other.deleted_at IS NULL
      ))`, userId),
      ...preparePurgeUserFromD1(c.env.DB, {
        id: userId,
        username: target.username,
        emailNormalized: target.emailNormalized,
      }),
    ])
  } catch (error) {
    if (planBatchAborted(error)) throw apiError(409, 'LAST_ADMIN', '不能永久删除最后一个管理员')
    if (error instanceof Error && error.message.includes('FOREIGN KEY constraint failed')) {
      throw apiError(409, 'USER_SUBSCRIPTION_HISTORY_RETAINED', '订阅历史需要保留，用户将留在回收站')
    }
    throw error
  }
  const removedKv = await scrubKvDelivery(c.env.DATA, userId, now)
  await scrubKvShares(c.env.DATA, userId, new Set([
    ...removedKv.map((subscription) => subscription.id),
  ]))
  return c.json({ purged: true, userId })
})

// Compatibility aliases use the same qualification codes as /invitations.
adminAccountRoutes.get('/invites', async c =>
  c.json(await executeWebAction(c, invitesList, {})))
adminAccountRoutes.post('/invites', async c => {
  let invite: unknown
  await executeWebAction(c, invitesCreate, { key: crypto.randomUUID() }, undefined,
    value => { invite = (value as { codes: unknown[] }).codes[0] })
  return c.json({ invite }, 201)
})
adminAccountRoutes.delete('/invites/:id', async c => {
  await executeWebAction(c, invitesDelete, { id: c.req.param('id') })
  return c.body(null, 204)
})

const mailTestSchema = z.object({ email: emailInputSchema })

// Send one test message through the configured mail provider (batch 5).
// The response reports the outcome instead of throwing, so the admin UI can
// show "not configured" and provider failures as data.
adminAccountRoutes.post('/mail/test', async (c) => {
  const input = await readJson(c, mailTestSchema)
  let original: MailSendResult | undefined
  const delivery = await executeWebAction(c, mailTestCreate, { ...input, key: crypto.randomUUID() }, undefined,
    result => { original = result as MailSendResult })
  const result = original ?? { ok: delivery.ok as boolean, provider: delivery.provider, error: '邮件投递结果待核对' }
  return c.json({
    ok: result.ok,
    provider: result.provider,
    ...(result.error ? { error: result.error } : {}),
  })
})
