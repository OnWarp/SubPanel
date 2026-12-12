import { logAudit } from '../admin/audit.js'
import { apiError } from '../platform/api-error.js'
import { hashPassword } from './password.js'
import { accountsUseD1, findAccountUserById } from './repository.js'
import { updateUserPasswordRow } from './user-mutations.js'
import { toPublicUser } from './schema.js'

export async function applyUserPassword(env: Env, userId: string, password: string, audit: {
  actorId: string
  action: 'users_password' | 'users_reset_password'
  detail: Record<string, unknown>
}) {
  if (!await accountsUseD1(env)) throw apiError(409, 'ACCOUNTS_MIGRATION_REQUIRED', '账户数据迁移完成后才能设置密码')
  const target = await findAccountUserById(env, userId)
  if (!target) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
  if (target.deletedAt) throw apiError(409, 'USER_DELETED', '用户已在回收站，请先恢复后再修改')
  if (target.role === 'admin') {
    throw apiError(409, 'ADMIN_PASSWORD_SELF_SERVICE', '管理员必须在账户安全中修改自己的密码')
  }
  // F01: single-row conditional update pinned to the current session version;
  // the version is incremented inside the SQL statement.
  const now = new Date().toISOString()
  const result = await updateUserPasswordRow(env.DB, {
    userId: target.id,
    expectedSessionVersion: target.sessionVersion,
    password: await hashPassword(password),
    now,
  })
  if (!result.meta.changes) throw apiError(409, 'VERSION_CONFLICT', '账户状态已变化，请刷新后重试')
  const updated = await findAccountUserById(env, target.id)
  if (!updated) throw new Error('Accounts snapshot is corrupt')
  await logAudit(env.DB, audit.actorId, audit.action, 'users', updated.id, audit.detail)
  return { user: toPublicUser(updated) }
}
