import { redactActivityUser } from '../activity/events.js'
import { logAudit } from '../admin/audit.js'
import { apiError } from '../platform/api-error.js'
import { readProfileFields, updateD1Profile, displayNameSchema, adminNoteSchema } from './profiles.js'
import { permissionUpdateSchema, writeUserPermissions, readUserPermissions } from './permissions.js'
import { accountsUseD1, findAccountUserById, readAccounts, writeAccounts } from './repository.js'
import {
  emailInputSchema,
  roleSchema,
  toPublicAccountUser,
  toPublicUser,
  usernameInputSchema,
} from './schema.js'
import { z } from 'zod'

// Administrators may coexist. Only the last active administrator is protected
// from demotion, disable, and soft delete, on both D1 and the legacy snapshot.
export const hasOtherAdmin = (
  users: ReadonlyArray<{ id: string, role: string, deletedAt: string | null }>,
  targetId: string,
): boolean => users.some(candidate => candidate.id !== targetId && candidate.role === 'admin' && !candidate.deletedAt)

export const adminUserUpdateFields = {
  email: emailInputSchema.optional(),
  enabled: z.boolean().optional(),
  role: roleSchema.optional(),
  username: usernameInputSchema.optional(),
  display_name: displayNameSchema.optional(),
  admin_note: adminNoteSchema.optional(),
}

export const adminUserUpdateSchema = z.object(adminUserUpdateFields)

export type UserAdminAudit = {
  actorId: string
  source: 'web' | 'mcp'
  requestId: string
  grantId?: string
}

function auditDetail(audit: UserAdminAudit, extra: Record<string, unknown> = {}) {
  return {
    source: audit.source,
    requestId: audit.requestId,
    ...(audit.grantId ? { grantId: audit.grantId } : {}),
    ...extra,
  }
}

async function recordUserAudit(env: Env, audit: UserAdminAudit, action: string, userId: string, extra?: Record<string, unknown>) {
  await logAudit(env.DB, audit.actorId, action, 'users', userId, auditDetail(audit, extra))
}

export async function updateAdminUser(env: Env, userId: string, input: z.infer<typeof adminUserUpdateSchema>, audit: UserAdminAudit) {
  if (Object.keys(input).length === 0) throw apiError(400, 'EMPTY_UPDATE', '没有可更新的字段')
  const accounts = await readAccounts(env)
  const index = accounts.users.findIndex(({ id }) => id === userId)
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

  if (await accountsUseD1(env)) {
    await updateD1Profile(env.DB, target.id, audit.actorId, input)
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
    await writeAccounts(env, { ...accounts, users: accounts.users.with(index, user) }, now)
  }
  const updated = await findAccountUserById(env, target.id)
  if (!updated) throw new Error('Accounts snapshot is corrupt')
  await recordUserAudit(env, audit, 'patch.users', target.id, {
    ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    ...(input.role !== undefined ? { role: input.role } : {}),
  })
  return { user: { ...toPublicAccountUser(updated), ...await readProfileFields(env.DB, target.id) } }
}

export async function recycleAdminUser(env: Env, userId: string, audit: UserAdminAudit) {
  const accounts = await readAccounts(env)
  const index = accounts.users.findIndex(({ id }) => id === userId)
  if (index < 0) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
  const target = accounts.users[index]
  if (target.deletedAt) throw apiError(409, 'USER_ALREADY_DELETED', '用户已在回收站')
  if (target.role === 'admin' && !hasOtherAdmin(accounts.users, target.id)) {
    throw apiError(409, 'LAST_ADMIN', '不能删除最后一个管理员')
  }

  const now = new Date().toISOString()
  const user = { ...target, deletedAt: now, sessionVersion: target.sessionVersion + 1, updatedAt: now }
  if (!await accountsUseD1(env)) await redactActivityUser(env.DB, target.id)
  await writeAccounts(env, { ...accounts, users: accounts.users.with(index, user) }, now)
  await recordUserAudit(env, audit, 'delete.users', target.id)
  return { user: toPublicUser(user) }
}

export async function saveAdminUserPermissions(
  env: Env,
  userId: string,
  input: z.infer<typeof permissionUpdateSchema>,
  audit: UserAdminAudit,
) {
  if (!await accountsUseD1(env)) throw apiError(409, 'PERMISSIONS_UNAVAILABLE', '权限分配暂不可用')
  await writeUserPermissions(env.DB, userId, audit.actorId, input, audit)
  return readUserPermissions(env.DB, userId)
}

export async function restoreAdminUser(env: Env, userId: string, audit: UserAdminAudit) {
  const accounts = await readAccounts(env)
  const index = accounts.users.findIndex(({ id }) => id === userId)
  if (index < 0) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
  const target = accounts.users[index]
  if (!target.deletedAt) throw apiError(409, 'USER_NOT_DELETED', '用户不在回收站')

  const now = new Date().toISOString()
  const user = { ...target, deletedAt: null, sessionVersion: target.sessionVersion + 1, updatedAt: now }
  await writeAccounts(env, { ...accounts, users: accounts.users.with(index, user) }, now)
  await recordUserAudit(env, audit, 'post.users.restore', target.id)
  return { user: toPublicUser(user) }
}
