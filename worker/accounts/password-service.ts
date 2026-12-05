import { logAudit } from '../admin/audit.js'
import { apiError } from '../platform/api-error.js'
import { hashPassword } from './password.js'
import { readAccounts, writeAccounts } from './repository.js'
import { toPublicUser } from './schema.js'

export async function applyUserPassword(env: Env, userId: string, password: string, audit: {
  actorId: string
  action: 'users_password' | 'users_reset_password'
  detail: Record<string, unknown>
}) {
  const accounts = await readAccounts(env)
  const index = accounts.users.findIndex(({ id }) => id === userId)
  if (index < 0) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
  if (accounts.users[index].deletedAt) throw apiError(409, 'USER_DELETED', '用户已在回收站，请先恢复后再修改')
  if (accounts.users[index].role === 'admin') {
    throw apiError(409, 'ADMIN_PASSWORD_SELF_SERVICE', '管理员必须在账户安全中修改自己的密码')
  }
  const now = new Date().toISOString()
  const user = {
    ...accounts.users[index],
    password: await hashPassword(password),
    sessionVersion: accounts.users[index].sessionVersion + 1,
    updatedAt: now,
  }
  await writeAccounts(env, { ...accounts, users: accounts.users.with(index, user) }, now)
  await logAudit(env.DB, audit.actorId, audit.action, 'users', user.id, audit.detail)
  return { user: toPublicUser(user) }
}
