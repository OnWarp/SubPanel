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
  countAdminUsers,
  listAdminUserRedemptions,
  listAdminUsers,
  purgeUserFromD1,
  type AdminUserFilters,
} from './d1-repository.js'
import {
  emailInputSchema,
  passwordInputSchema,
  roleSchema,
  usernameInputSchema,
  toPublicAccountUser,
  toPublicUser,
} from './schema.js'
import { deleteCompiledArtifacts, readDeliveryKv, writeDeliveryKv } from '../delivery/repository.js'
import {
  deleteShareCompiled,
  deleteShareKv,
  listAllSharesKv,
  removeIndexHashKv,
  subscriptionIndexKey,
  userIndexKey,
} from '../shares/repository.js'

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

const parseAdminUserFilters = (query: Record<string, string | undefined>): AdminUserFilters => {
  const needle = query.q?.trim().toLowerCase()
  return {
    query: needle ? needle : null,
    role: query.role === 'admin' || query.role === 'user' ? query.role : null,
    enabled: query.status === 'enabled' ? true : query.status === 'disabled' ? false : null,
    deleted: query.deleted === 'only' || query.deleted === 'all' ? query.deleted : 'active',
    expirySoon: query.expiry === 'soon',
    planExpiryDays: query.expiry === 'plans-24h' ? 1 : query.expiry === 'plans-7d' ? 7 : undefined,
  }
}

const parsePagination = (query: Record<string, string | undefined>): { page: number, pageSize: number } => {
  const page = Number.parseInt(query.page ?? '', 10)
  const pageSize = Number.parseInt(query.pageSize ?? '', 10)
  return {
    page: Number.isFinite(page) && page > 0 ? page : 1,
    pageSize: Number.isFinite(pageSize) && pageSize > 0 ? Math.min(pageSize, 100) : 20,
  }
}

// Administrators may coexist; the guard rails only protect the LAST active
// one from losing that status (demote / disable / soft delete / purge).
const hasOtherAdmin = (
  users: ReadonlyArray<{ id: string, role: string, deletedAt: string | null }>,
  targetId: string,
): boolean => users.some(
  (candidate) => candidate.id !== targetId && candidate.role === 'admin' && !candidate.deletedAt,
)

// Delivery may still live in KV while accounts already run on D1; a purge
// has to sweep the KV snapshot too, or the user's subscriptions would stay
// listed there (public delivery still stops, because the owner lookup
// fails, but the records must actually go). The KV-explicit repository
// variants are used on purpose: the dispatching read/write pair follows
// the delivery module flag and would miss the frozen KV snapshot once the
// module runs on D1.
async function scrubKvDelivery(
  kv: KVNamespace,
  userId: string,
  now: string,
): Promise<Array<{ id: string, tokenHash: string }>> {
  const delivery = await readDeliveryKv(kv).catch(() => null)
  if (!delivery) return []
  const removed = delivery.subscriptions.filter((subscription) => subscription.userId === userId)
  if (removed.length === 0) return []
  await writeDeliveryKv(kv, {
    ...delivery,
    subscriptions: delivery.subscriptions.filter((subscription) => subscription.userId !== userId),
  }, now)
  for (const subscription of removed) await deleteCompiledArtifacts(kv, subscription.tokenHash)
  return removed
}

// Shares live in KV unless the shares module itself runs on D1; a purge has
// to sweep both stores so no share record keeps pointing at a deleted user
// or at one of their subscriptions.
async function scrubKvShares(
  kv: KVNamespace,
  userId: string,
  subscriptionIds: ReadonlySet<string>,
): Promise<void> {
  const shares = await listAllSharesKv(kv).catch(() => [])
  for (const share of shares) {
    if (share.ownerUserId === userId || (share.subscriptionId !== null && subscriptionIds.has(share.subscriptionId))) {
      // Same cleanup removeShare performs (record, both indexes, compiled
      // artifacts), spelled out with the KV-explicit variants so it also
      // reaches KV-era records after the shares module moved to D1.
      await deleteShareKv(kv, share.tokenHash).catch(() => undefined)
      await removeIndexHashKv(kv, userIndexKey(share.ownerUserId), share.tokenHash).catch(() => undefined)
      if (share.subscriptionId) await removeIndexHashKv(kv, subscriptionIndexKey(share.subscriptionId), share.tokenHash).catch(() => undefined)
      await deleteShareCompiled(kv, share.tokenHash).catch(() => undefined)
    }
  }
}
export const adminAccountRoutes = new Hono<AppEnv>()

adminAccountRoutes.get('/users', async (c) => {
  const filters = parseAdminUserFilters(c.req.query())
  const { page, pageSize } = parsePagination(c.req.query())
  if (await accountsUseD1(c.env)) {
    const [listed, total] = await Promise.all([
      listAdminUsers(c.env.DB, filters, pageSize, (page - 1) * pageSize),
      countAdminUsers(c.env.DB, filters),
    ])
    return c.json({
      users: listed.map((user) => ({ ...toPublicAccountUser(user), subscriptionCount: user.subscriptionCount, expiringPlans: user.expiringPlans })),
      total,
      page,
      pageSize,
    })
  }
  const accounts = await readAccounts(c.env)
  const filtered = (filters.expirySoon || filters.planExpiryDays) ? [] : accounts.users.filter((user) => {
    if (filters.deleted === 'active' && user.deletedAt) return false
    if (filters.deleted === 'only' && !user.deletedAt) return false
    if (filters.role !== null && user.role !== filters.role) return false
    if (filters.enabled !== null && user.enabled !== filters.enabled) return false
    if (filters.query !== null && !user.username.toLowerCase().includes(filters.query)) return false
    return true
  })
  return c.json({
    users: filtered
      .slice((page - 1) * pageSize, page * pageSize)
      .map((user) => ({ ...toPublicUser(user), subscriptionCount: 0 })),
    total: filtered.length,
    page,
    pageSize,
  })
})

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
