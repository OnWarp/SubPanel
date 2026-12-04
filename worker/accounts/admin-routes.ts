import { searchAdminUsers } from './admin-search.js'
import { redactActivityUser } from '../activity/events.js'
import { getAdminSubscriptionPlanSummary } from '../plans/admin-summary.js'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { apiError } from '../platform/api-error.js'
import { createInviteCodes, disableInviteCode, importLegacyInvites, listInviteCodes } from './invite-codes.js'
import { readJson } from '../platform/http.js'
import { DomainService } from '../domains/domain-service.js'
import { sendTestEmail } from './email.js'
import { hashPassword } from './password.js'
import { accountsUseD1, findAccountUserById, readAccounts, writeAccounts } from './repository.js'
import {
  listAdminUserRedemptions,
  purgeUserFromD1,
} from './d1-repository.js'
import {
  emailInputSchema,
  passwordInputSchema,
  roleSchema,
  usernameInputSchema,
  toPublicAccountUser,
  toPublicUser,
} from './schema.js'
import { scrubKvDelivery, scrubKvShares } from './purge-cleanup.js'
import { permissionUpdateSchema, readUserPermissions, writeUserPermissions } from './permissions.js'
import { adminNoteSchema, displayNameSchema, readProfileFields, updateD1Profile } from './profiles.js'

const updateUserSchema = z.object({
  email: emailInputSchema.optional(),
  enabled: z.boolean().optional(),
  role: roleSchema.optional(),
  username: usernameInputSchema.optional(),
  display_name: displayNameSchema.optional(),
  admin_note: adminNoteSchema.optional(),
})
const resetPasswordSchema = z.object({ newPassword: passwordInputSchema })

// Administrators may coexist; the guard rails only protect the LAST active
// one from losing that status (demote / disable / soft delete / purge).
const hasOtherAdmin = (
  users: ReadonlyArray<{ id: string, role: string, deletedAt: string | null }>,
  targetId: string,
): boolean => users.some(
  (candidate) => candidate.id !== targetId && candidate.role === 'admin' && !candidate.deletedAt,
)

export const adminAccountRoutes = new Hono<AppEnv>()

adminAccountRoutes.get('/users', async c => c.json(await searchAdminUsers(c.env, c.req.query())))

adminAccountRoutes.get('/users/:id', async (c) => {
  const userId = c.req.param('id')
  const accountUser = await findAccountUserById(c.env, userId)
  if (!accountUser) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
  if (await accountsUseD1(c.env)) {
    const [access, invitationRedemptions] = await Promise.all([
      c.env.DB.prepare("SELECT count(*) AS count FROM user_plans WHERE user_id=? AND status='active'")
        .bind(userId).first<{ count: number }>(),
      listAdminUserRedemptions(c.env.DB, userId),
    ])
    return c.json({
      user: { ...toPublicAccountUser(accountUser), ...await readProfileFields(c.env.DB, userId), subscriptionCount: access?.count ?? 0 },
      entitlement: await getAdminSubscriptionPlanSummary(c.env.DB, accountUser.id),
      subscriptions: [],
      invitationRedemptions,
    })
  }
  return c.json({
    user: { ...toPublicAccountUser(accountUser), ...await readProfileFields(c.env.DB, userId), subscriptionCount: 0 },
    entitlement: await getAdminSubscriptionPlanSummary(c.env.DB, accountUser.id),
    subscriptions: [],
    // KV mode never recorded redemptions once an invite was consumed.
    invitationRedemptions: [],
  })
})

adminAccountRoutes.patch('/users/:id', async (c) => {
  const input = await readJson(c, updateUserSchema)
  if (Object.keys(input).length === 0) {
    throw apiError(400, 'EMPTY_UPDATE', '没有可更新的字段')
  }
  const accounts = await readAccounts(c.env)
  const index = accounts.users.findIndex(({ id }) => id === c.req.param('id'))
  if (index < 0) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
  const target = accounts.users[index]
  if (target.deletedAt) throw apiError(409, 'USER_DELETED', '用户已在回收站，请先恢复后再修改')
  const demotesAdmin = target.role === 'admin' && input.role === 'user'
  const disablesAdmin = target.role === 'admin' && input.enabled === false
  if ((demotesAdmin || disablesAdmin) && !hasOtherAdmin(accounts.users, target.id)) {
    throw apiError(409, 'LAST_ADMIN', '不能停用或降级最后一个管理员')
  }
  const promotes = target.role === 'user' && input.role === 'admin'
  if (promotes && !target.enabled && input.enabled !== true) {
    throw apiError(409, 'USER_DISABLED', '停用中的用户不能设为管理员')
  }

  const d1 = await accountsUseD1(c.env)
  const actorId = c.get('principal').id
  if (d1) {
    await updateD1Profile(c.env.DB, target.id, actorId, input)
  } else {
    if (input.email !== undefined) throw apiError(409, 'EMAIL_CHANGE_UNAVAILABLE', '邮箱更换暂不可用')
    if (input.username !== undefined || input.display_name !== undefined || input.admin_note !== undefined) {
      throw apiError(409, 'PROFILE_UNAVAILABLE', '用户资料暂不可修改')
    }
    const now = new Date().toISOString()
    const enabled = input.enabled ?? target.enabled
    const role = input.role ?? target.role
    const changed = enabled !== target.enabled || role !== target.role
    const user = { ...target, enabled, role, sessionVersion: target.sessionVersion + Number(changed), updatedAt: now }
    await writeAccounts(c.env, { ...accounts, users: accounts.users.with(index, user) }, now)
  }
  const updated = await findAccountUserById(c.env, target.id)
  if (!updated) throw new Error('Accounts snapshot is corrupt')
  return c.json({ user: { ...toPublicAccountUser(updated), ...await readProfileFields(c.env.DB, target.id) } })
})

adminAccountRoutes.get('/users/:id/permissions', async (c) => {
  return c.json(await readUserPermissions(c.env.DB, c.req.param('id')))
})

adminAccountRoutes.patch('/users/:id/permissions', async (c) => {
  const input = await readJson(c, permissionUpdateSchema, 400)
  if (!await accountsUseD1(c.env)) throw apiError(409, 'PERMISSIONS_UNAVAILABLE', '权限分配暂不可用')
  const userId = c.req.param('id')
  await writeUserPermissions(c.env.DB, userId, c.get('principal').id, input)
  return c.json(await readUserPermissions(c.env.DB, userId))
})

adminAccountRoutes.post('/users/:id/password', async (c) => {
  const input = await readJson(c, resetPasswordSchema)
  const accounts = await readAccounts(c.env)
  const index = accounts.users.findIndex(({ id }) => id === c.req.param('id'))
  if (index < 0) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
  if (accounts.users[index].deletedAt) throw apiError(409, 'USER_DELETED', '用户已在回收站，请先恢复后再修改')
  if (accounts.users[index].role === 'admin') {
    throw apiError(409, 'ADMIN_PASSWORD_SELF_SERVICE', '管理员必须在账户安全中修改自己的密码')
  }

  const now = new Date().toISOString()
  const user = {
    ...accounts.users[index],
    password: await hashPassword(input.newPassword),
    sessionVersion: accounts.users[index].sessionVersion + 1,
    updatedAt: now,
  }
  await writeAccounts(c.env, { ...accounts, users: accounts.users.with(index, user) }, now)
  return c.json({ user: toPublicUser(user) })
})

// Batch 8 endpoint: same guard rails as /password, but the freshly set
// password is returned once as a temporary password so the administrator
// can hand it to the user (the invite-link reveal follows the same rule).
adminAccountRoutes.post('/users/:id/reset-password', async (c) => {
  const input = await readJson(c, resetPasswordSchema)
  const accounts = await readAccounts(c.env)
  const index = accounts.users.findIndex(({ id }) => id === c.req.param('id'))
  if (index < 0) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
  if (accounts.users[index].deletedAt) throw apiError(409, 'USER_DELETED', '用户已在回收站，请先恢复后再修改')
  if (accounts.users[index].role === 'admin') {
    throw apiError(409, 'ADMIN_PASSWORD_SELF_SERVICE', '管理员必须在账户安全中修改自己的密码')
  }

  const now = new Date().toISOString()
  const user = {
    ...accounts.users[index],
    password: await hashPassword(input.newPassword),
    sessionVersion: accounts.users[index].sessionVersion + 1,
    updatedAt: now,
  }
  await writeAccounts(c.env, { ...accounts, users: accounts.users.with(index, user) }, now)
  return c.json({ user: toPublicUser(user), temporaryPassword: input.newPassword })
})

adminAccountRoutes.delete('/users/:id', async (c) => {
  const accounts = await readAccounts(c.env)
  const index = accounts.users.findIndex(({ id }) => id === c.req.param('id'))
  if (index < 0) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
  const target = accounts.users[index]
  if (target.deletedAt) throw apiError(409, 'USER_ALREADY_DELETED', '用户已在回收站')
  if (target.role === 'admin' && !hasOtherAdmin(accounts.users, target.id)) {
    throw apiError(409, 'LAST_ADMIN', '不能删除最后一个管理员')
  }

  const now = new Date().toISOString()
  const user = {
    ...target,
    deletedAt: now,
    sessionVersion: target.sessionVersion + 1,
    updatedAt: now,
  }
  if (!await accountsUseD1(c.env)) await redactActivityUser(c.env.DB, target.id)
  await writeAccounts(c.env, { ...accounts, users: accounts.users.with(index, user) }, now)
  return c.json({ user: toPublicUser(user) })
})

adminAccountRoutes.post('/users/:id/restore', async (c) => {
  const accounts = await readAccounts(c.env)
  const index = accounts.users.findIndex(({ id }) => id === c.req.param('id'))
  if (index < 0) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
  const target = accounts.users[index]
  if (!target.deletedAt) throw apiError(409, 'USER_NOT_DELETED', '用户不在回收站')

  const now = new Date().toISOString()
  const user = {
    ...target,
    deletedAt: null,
    sessionVersion: target.sessionVersion + 1,
    updatedAt: now,
  }
  await writeAccounts(c.env, { ...accounts, users: accounts.users.with(index, user) }, now)
  return c.json({ user: toPublicUser(user) })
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
adminAccountRoutes.get('/invites', async (c) => {
  await importLegacyInvites(c.env)
  return c.json({ invites: await listInviteCodes(c.env.DB) })
})
adminAccountRoutes.post('/invites', async (c) => {
  const [invite] = await createInviteCodes(c.env.DB, c.get('principal').id, { type: 'batch', count: 1, expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() })
  const link = await new DomainService(c.env.DB).buildPanelUrl(`/invite/${invite.code}`)
  return c.json({ invite: { ...invite, link } }, 201)
})
adminAccountRoutes.delete('/invites/:id', async (c) => {
  await importLegacyInvites(c.env)
  await disableInviteCode(c.env.DB, c.req.param('id'))
  return c.body(null, 204)
})

const mailTestSchema = z.object({ email: emailInputSchema })

// Send one test message through the configured mail provider (batch 5).
// The response reports the outcome instead of throwing, so the admin UI can
// show "not configured" and provider failures as data.
adminAccountRoutes.post('/mail/test', async (c) => {
  const input = await readJson(c, mailTestSchema)
  const result = await sendTestEmail(input.email)
  return c.json({
    ok: result.ok,
    provider: result.provider,
    ...(result.error ? { error: result.error } : {}),
  })
})
