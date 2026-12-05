import { mailTestCreate } from './mail-test-action.js'
import { redactActivityUser } from '../activity/events.js'
import { readUserDetail, searchUsers, listUserPermissions, recycleUser, restoreUser, updateUser, updateUserPermissions, usersPassword, usersResetPassword } from './admin-actions.js'
import { stagePasswordMaterial } from './password-material.js'
import { adminUserUpdateSchema, hasOtherAdmin } from './admin-service.js'
import { executeWebAction } from '../admin/actions/web.js'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { apiError } from '../platform/api-error.js'
import { invitesCreate, invitesDelete, invitesList } from './registration-actions.js'
import { readJson } from '../platform/http.js'
import type { MailSendResult } from './email.js'
import { accountsUseD1, findAccountUserById, readAccounts, writeAccounts } from './repository.js'
import { purgeUserFromD1 } from './d1-repository.js'
import {
  emailInputSchema,
  passwordInputSchema,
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

adminAccountRoutes.patch('/users/:id', async (c) => {
  const input = await readJson(c, adminUserUpdateSchema)
  return c.json(await executeWebAction(c, updateUser, { userId: c.req.param('id'), ...input }))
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
  const accounts = await readAccounts(c.env)
  const target = accounts.users.find(({ id }) => id === c.req.param('id'))
  if (!target) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
  if (!target.deletedAt) throw apiError(409, 'USER_NOT_DELETED', '请先将用户移入回收站，再执行永久删除')
  if (target.role === 'admin' && !hasOtherAdmin(accounts.users, target.id)) {
    throw apiError(409, 'LAST_ADMIN', '不能永久删除最后一个管理员')
  }
  const retained = await c.env.DB.prepare(`SELECT 1 WHERE
    EXISTS (SELECT 1 FROM user_subscription_shares WHERE user_id=?)`).bind(target.id).first()
  if (retained) throw apiError(409, 'USER_SUBSCRIPTION_HISTORY_RETAINED', '订阅历史需要保留，用户将留在回收站')
  const now = new Date().toISOString()
  const userId = target.id
  if (await accountsUseD1(c.env)) {
    // D1 first so a retained reference can abort the purge before KV cleanup.
    const accountUser = await findAccountUserById(c.env, userId)
    await purgeUserFromD1(c.env.DB, {
      id: userId,
      username: target.username,
      emailNormalized: accountUser?.emailNormalized ?? null,
    }).catch(error => {
      if (error instanceof Error && error.message.includes('FOREIGN KEY constraint failed')) {
        throw apiError(409, 'USER_SUBSCRIPTION_HISTORY_RETAINED', '订阅历史需要保留，用户将留在回收站')
      }
      throw error
    })
    const removedKv = await scrubKvDelivery(c.env.DATA, userId, now)
    await scrubKvShares(c.env.DATA, userId, new Set([
      ...removedKv.map((subscription) => subscription.id),
    ]))
  } else {
    const removed = await scrubKvDelivery(c.env.DATA, userId, now)
    await scrubKvShares(c.env.DATA, userId, new Set(removed.map((subscription) => subscription.id)))
    await redactActivityUser(c.env.DB, userId)
  }
  await writeAccounts(c.env, { ...accounts, users: accounts.users.filter((user) => user.id !== userId) }, now)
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
