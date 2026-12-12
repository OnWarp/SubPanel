import { logAudit } from '../admin/audit.js'
import { apiError } from '../platform/api-error.js'
import { readProfileFields, updateD1Profile, displayNameSchema, adminNoteSchema } from './profiles.js'
import { permissionUpdateSchema, writeUserPermissions, readUserPermissions } from './permissions.js'
import { accountsUseD1, findAccountUserById } from './repository.js'
import { hasOtherActiveAdmin, restoreUserRow, softDeleteUserRow } from './user-mutations.js'
import {
  emailInputSchema,
  roleSchema,
  toPublicAccountUser,
  toPublicUser,
  usernameInputSchema,
} from './schema.js'
import { z } from 'zod'

// Security fix F01/F02: account mutations are single-row conditional updates
// (worker/accounts/user-mutations.ts), never whole-snapshot writes. An active
// administrator is role='admin' AND enabled=1 AND deleted_at IS NULL, and the
// last active administrator is protected inside the same write statement.

const MIGRATION_REQUIRED = () => apiError(409, 'ACCOUNTS_MIGRATION_REQUIRED', '账户数据迁移完成后才支持该操作')

// N01: general profile fields stay under users.update; the identity factor
// (email), role and enabled state are split into their own permissions.
// Promotion to administrator and administrator email changes additionally
// require the independent permissions below, so a grant holding only the old
// users.update write can no longer escalate itself or hijack an admin's
// recovery channel. Web administrators hold a global grant and are unaffected.
export const adminGrantPermission = 'users.admin.grant'
export const adminEmailChangePermission = 'users.admin.email.update'

export const adminProfileUpdateFields = {
  username: usernameInputSchema.optional(),
  display_name: displayNameSchema.optional(),
  admin_note: adminNoteSchema.optional(),
}

export const adminUserUpdateFields = {
  email: emailInputSchema.optional(),
  enabled: z.boolean().optional(),
  role: roleSchema.optional(),
  ...adminProfileUpdateFields,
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
  if (!await accountsUseD1(env)) throw MIGRATION_REQUIRED()
  const target = await findAccountUserById(env, userId)
  if (!target) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
  if (target.deletedAt) throw apiError(409, 'USER_DELETED', '用户已在回收站，请先恢复后再修改')
  const promotes = target.role === 'user' && input.role === 'admin'
  if (promotes && !target.enabled && input.enabled !== true) {
    throw apiError(409, 'USER_DISABLED', '停用中的用户不能设为管理员')
  }
  // The last-active-admin guard lives in the UPDATE statement itself
  // (profiles.ts), so concurrent disposals of the other admin cannot race
  // past a read-before-check.
  await updateD1Profile(env.DB, target.id, audit.actorId, input)
  const updated = await findAccountUserById(env, target.id)
  if (!updated) throw new Error('Accounts snapshot is corrupt')
  await recordUserAudit(env, audit, 'patch.users', target.id, {
    ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    ...(input.role !== undefined ? { role: input.role } : {}),
  })
  return { user: { ...toPublicAccountUser(updated), ...await readProfileFields(env.DB, target.id) } }
}

export async function recycleAdminUser(env: Env, userId: string, audit: UserAdminAudit) {
  if (!await accountsUseD1(env)) throw MIGRATION_REQUIRED()
  const target = await findAccountUserById(env, userId)
  if (!target) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
  if (target.deletedAt) throw apiError(409, 'USER_ALREADY_DELETED', '用户已在回收站')

  const now = new Date().toISOString()
  const result = await softDeleteUserRow(env.DB, {
    userId: target.id,
    expectedSessionVersion: target.sessionVersion,
    now,
  })
  if (!result.meta.changes) {
    if (target.role === 'admin' && !await hasOtherActiveAdmin(env.DB, target.id)) {
      throw apiError(409, 'LAST_ADMIN', '不能删除最后一个管理员')
    }
    throw apiError(409, 'VERSION_CONFLICT', '账户状态已变化，请刷新后重试')
  }
  const updated = await findAccountUserById(env, target.id)
  if (!updated) throw new Error('Accounts snapshot is corrupt')
  await recordUserAudit(env, audit, 'delete.users', target.id)
  return { user: toPublicUser(updated) }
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
  if (!await accountsUseD1(env)) throw MIGRATION_REQUIRED()
  const target = await findAccountUserById(env, userId)
  if (!target) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
  if (!target.deletedAt) throw apiError(409, 'USER_NOT_DELETED', '用户不在回收站')

  const now = new Date().toISOString()
  const result = await restoreUserRow(env.DB, {
    userId: target.id,
    expectedSessionVersion: target.sessionVersion,
    now,
  })
  if (!result.meta.changes) throw apiError(409, 'VERSION_CONFLICT', '账户状态已变化，请刷新后重试')
  const updated = await findAccountUserById(env, target.id)
  if (!updated) throw new Error('Accounts snapshot is corrupt')
  await recordUserAudit(env, audit, 'post.users.restore', target.id)
  return { user: toPublicUser(updated) }
}
