import { auditStatement } from '../admin/audit.js'
import { planBatchAborted, requireInBatch } from '../plans/service.js'
import { tokenDigest } from '../mcp/oauth.js'
import { decodeCursor, encodeCursor } from '../platform/cursor.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { preparePurgeUserFromD1 } from './d1-repository.js'
import { accountsUseD1, findAccountUserById } from './repository.js'
import { z } from 'zod'
import { defineAdminAction, type ActionContext } from '../admin/actions/registry.js'
import { searchAdminUsers } from './admin-search.js'
import { readAdminUserDetail } from './admin-detail.js'
import {
  adminEmailChangePermission, adminGrantPermission, adminProfileUpdateFields, recycleAdminUser, restoreAdminUser,
  saveAdminUserPermissions, updateAdminUser, type UserAdminAudit,
} from './admin-service.js'
import { emailInputSchema, roleSchema } from './schema.js'
import { permissionKeys, permissionUpdateSchema, readUserPermissions } from './permissions.js'
import { takePasswordMaterial } from './password-material.js'
import { applyUserPassword } from './password-service.js'
import { planAudit } from '../plans/admin-runtime.js'

export const searchUsers = defineAdminAction({
  id: 'user_search',
  title: '搜索用户',
  description: '按用户名、角色、状态和到期时间搜索授权范围内的用户，每页最多 100 条',
  permission: 'users.read',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({
    q: z.string().max(200).optional(),
    role: z.enum(['admin', 'user']).optional(),
    status: z.enum(['enabled', 'disabled']).optional(),
    deleted: z.enum(['active', 'only', 'all']).optional(),
    expiry: z.enum(['soon', 'plans-24h', 'plans-7d']).optional(),
    cursor: z.string().optional(),
    page: z.number().int().min(1).max(100_000).default(1),
    pageSize: z.number().int().min(1).max(100).default(20),
  }),
  output: z.strictObject({
    users: z.array(z.strictObject({ id: z.string(), username: z.string(), role: z.enum(['admin', 'user']), enabled: z.boolean() })),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
    nextCursor: z.string().optional(),
  }),
  async handler({ env, userScope, grantId, capture, webInput }, { page, pageSize, cursor, ...filters }) {
    if (!grantId && capture && webInput !== undefined) {
      const result = await searchAdminUsers(env, z.record(z.string(), z.string()).parse(webInput))
      capture(result)
      return { ...result, users: result.users.map(({ id, username, role, enabled }) => ({ id, username, role, enabled })) }
    }
    const afterId = cursor === undefined ? undefined : decodeCursor(cursor, /^users:usr_[1-9]\d{0,18}$/).slice('users:'.length)
    if (afterId !== undefined && page !== 1) throw apiError(400, 'VALIDATION_FAILED', '分页参数无效')
    const result = await searchAdminUsers(env, { ...filters, page: String(page), pageSize: String(pageSize) }, {
      ids: userScope === 'all' ? undefined : userScope,
      searchEmail: false,
      pagination: { afterId },
    })
    const users = result.users.slice(0, pageSize).map(({ id, username, role, enabled }) => ({ id, username, role, enabled }))
    return {
      ...result,
      users,
      ...(result.users.length > pageSize ? { nextCursor: encodeCursor('users:' + users[users.length - 1].id) } : {}),
    }
  },
})

export const purgeRecycledUser = defineAdminAction({
  id: 'user_purge',
  title: '永久删除回收站用户',
  description: '先取得永久删除预览与审批地址。管理员在面板确认后，用审批编号再次提交',
  permission: 'users.purge',
  risk: 'high',
  retry: 'approval',
  input: z.strictObject({ userId: z.string().min(1).max(512), approvalId: z.uuid().optional() }),
  output: z.strictObject({
    state: z.enum(['approval_required', 'queued']),
    approvalId: z.uuid(),
    approvalUrl: z.string().optional(),
    expiresAt: z.number().int().optional(),
    userId: z.string(),
  }),
  async handler({ env, principal, grantId, grantRevision, requestId, userScope }, { userId, approvalId }) {
    if (userScope !== 'all' && !userScope.includes(userId)) throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
    if (!await accountsUseD1(env)) throw apiError(409, 'VERSION_CONFLICT', '账户迁移完成后才能永久删除')
    const user = await findAccountUserById(env, userId)
    if (!user || user.role === 'admin') throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
    if (!user.deletedAt) throw apiError(409, 'VERSION_CONFLICT', '用户已离开回收站')
    const { DB: db } = env
    const now = Date.now()
    const grant = await db.prepare('SELECT revision, resource FROM mcp_grants WHERE id=?')
      .bind(grantId).first<{ revision: number; resource: string }>()
    if (!grant || grant.revision !== grantRevision) throw apiError(403, 'FORBIDDEN', '连接不可用')
    const digest = await tokenDigest(userId)
    const retained = await db.prepare('SELECT 1 FROM user_subscription_shares WHERE user_id=? LIMIT 1').bind(userId).first()
    if (retained) throw apiError(409, 'VERSION_CONFLICT', '订阅历史需要保留')
    if (!approvalId) {
      const id = crypto.randomUUID()
      const expiresAt = now + 600_000
      await db.prepare(`INSERT INTO mcp_approvals
        (id,grant_id,action_id,target_id,parameter_digest,target_version,grant_revision,expires_at)
        VALUES (?,?,'user_purge',?,?,?,?,?)`).bind(id, grantId, userId, digest, user.updatedAt, grant.revision, expiresAt).run()
      return { state: 'approval_required' as const, approvalId: id,
        approvalUrl: new URL('/system/agent?approval=' + id, grant.resource).href, userId, expiresAt }
    }
    const approval = await db.prepare(`SELECT expires_at, approved_at, consumed_at, target_version, grant_revision
      FROM mcp_approvals WHERE id=? AND grant_id=? AND action_id='user_purge' AND target_id=? AND parameter_digest=?`)
      .bind(approvalId, grantId, userId, digest).first<{
        expires_at: number; approved_at: number | null; consumed_at: number | null; target_version: string; grant_revision: number
      }>()
    if (!approval || approval.expires_at <= now || approval.consumed_at !== null || approval.approved_at === null) {
      throw apiError(409, 'APPROVAL_EXPIRED', '请重新预览并在面板确认')
    }
    if (approval.target_version !== user.updatedAt || approval.grant_revision !== grant.revision) {
      throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
    }
    try {
      await db.batch([
        requireInBatch(db, `EXISTS (SELECT 1 FROM mcp_approvals WHERE id=? AND approved_by=? AND consumed_at IS NULL AND expires_at>?)
          AND EXISTS (SELECT 1 FROM mcp_grants WHERE id=? AND revision=? AND revoked_at IS NULL AND paused_at IS NULL AND expires_at>?)
          AND EXISTS (SELECT 1 FROM users WHERE id=? AND role='user' AND updated_at=? AND deleted_at IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM user_subscription_shares WHERE user_id=?)
          AND EXISTS (SELECT 1 FROM users WHERE id=? AND enabled=1 AND role='admin' AND deleted_at IS NULL AND session_version=?)
          AND EXISTS (SELECT 1 FROM system_settings WHERE key='mcp_enabled' AND value='true')`,
        approvalId, principal.id, now, grantId, grant.revision, now, userId, user.updatedAt, userId, principal.id, principal.sessionVersion),
        db.prepare('UPDATE mcp_approvals SET consumed_at=? WHERE id=?').bind(now, approvalId),
        ...preparePurgeUserFromD1(db, { id: user.id, username: user.username, emailNormalized: user.emailNormalized }),
        auditStatement(db, principal.id, 'user.purge', 'users', userId, { source: 'mcp', grantId, requestId, approvalId }),
        db.prepare('INSERT INTO mcp_cleanup_jobs (id,target_id,next_attempt_at,created_at) VALUES (?,?,?,?)')
          .bind(approvalId, userId, now, now),
      ])
    } catch (error) {
      if (planBatchAborted(error) || error instanceof Error && error.message.includes('FOREIGN KEY constraint failed')) {
        throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
      }
      throw error
    }
    return { state: 'queued' as const, approvalId, userId }
  },
})

const userIdInput = z.string().min(1).max(512)

function userAudit(context: ActionContext): UserAdminAudit {
  return {
    actorId: context.principal.id,
    source: context.grantId ? 'mcp' : 'web',
    requestId: context.requestId,
    ...(context.grantId ? { grantId: context.grantId } : {}),
  }
}

function requireUserScope(userScope: ActionContext['userScope'], userId: string) {
  if (userScope !== 'all' && !userScope.includes(userId)) throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
}

function rethrowMissingUser(error: unknown, grantId: string): never {
  if (grantId && error instanceof ApiError && error.status === 404) throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
  throw error
}

const publicUserResult = z.strictObject({
  id: z.string(),
  username: z.string(),
  role: z.enum(['admin', 'user']),
  enabled: z.boolean(),
  deletedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

const adminUserResult = publicUserResult.extend({
  email: z.string().nullable(),
  emailVerifiedAt: z.string().nullable(),
  display_name: z.string().nullable(),
  last_login_at: z.string().nullable(),
  admin_note: z.string().nullable(),
})

const permissionEffect = z.enum(['inherit', 'allow', 'deny'])
const permissionsResult = z.strictObject({
  user_id: z.string(),
  version: z.number().int(),
  permissions: z.array(z.strictObject({
    permission_key: z.enum(permissionKeys),
    override: permissionEffect,
    default: z.enum(['allow', 'deny']),
    effective: z.enum(['allow', 'deny']),
    source: z.enum(['default', 'override']),
  })),
})

// N01: web administrators hold a global grant (empty grantId) and pass every
// split permission; MCP grants must hold the independent permission
// explicitly, so legacy users.update grants can no longer escalate.
async function grantAllows(env: Env, grantId: string, permission: string): Promise<boolean> {
  if (!grantId) return true
  const row = await env.DB.prepare('SELECT permissions FROM mcp_grants WHERE id=? AND revoked_at IS NULL AND paused_at IS NULL AND expires_at>?')
    .bind(grantId, Date.now()).first<{ permissions: string }>()
  return row !== null && (JSON.parse(row.permissions) as string[]).includes(permission)
}

export const updateUser = defineAdminAction({
  id: 'user_update',
  title: '更新用户资料',
  description: '修改授权范围内用户的用户名、显示名或备注。角色、启用状态和邮箱由各自独立权限的操作负责',
  permission: 'users.update',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ userId: userIdInput, ...adminProfileUpdateFields }),
  output: z.strictObject({ user: adminUserResult }),
  async handler(context, { userId, ...input }) {
    requireUserScope(context.userScope, userId)
    try {
      return await updateAdminUser(context.env, userId, input, userAudit(context))
    } catch (error) {
      rethrowMissingUser(error, context.grantId)
    }
  },
})

export const updateUserEmail = defineAdminAction({
  id: 'user_update_email',
  title: '更新用户邮箱',
  description: '修改授权范围内用户的认证邮箱并立即标记为已验证。修改管理员的认证邮箱还需要独立的管理员邮箱变更权限',
  permission: 'users.email.update',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ userId: userIdInput, email: emailInputSchema }),
  output: z.strictObject({ user: adminUserResult }),
  async handler(context, { userId, email }) {
    requireUserScope(context.userScope, userId)
    try {
      const target = await findAccountUserById(context.env, userId)
      if (!target) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
      if (target.role === 'admin' && !await grantAllows(context.env, context.grantId, adminEmailChangePermission)) {
        throw apiError(403, 'FORBIDDEN', '操作未获授权')
      }
      return await updateAdminUser(context.env, userId, { email }, userAudit(context))
    } catch (error) {
      rethrowMissingUser(error, context.grantId)
    }
  },
})

export const updateUserRole = defineAdminAction({
  id: 'user_update_role',
  title: '更新用户角色',
  description: '修改授权范围内用户的角色并在变化时使会话失效。提升为管理员还需要独立的提权权限，降级保留最后一名管理员',
  permission: 'users.role.update',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ userId: userIdInput, role: roleSchema }),
  output: z.strictObject({ user: adminUserResult }),
  async handler(context, { userId, role }) {
    requireUserScope(context.userScope, userId)
    try {
      const target = await findAccountUserById(context.env, userId)
      if (!target) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
      if (role === 'admin' && target.role === 'user' && !await grantAllows(context.env, context.grantId, adminGrantPermission)) {
        throw apiError(403, 'FORBIDDEN', '操作未获授权')
      }
      return await updateAdminUser(context.env, userId, { role }, userAudit(context))
    } catch (error) {
      rethrowMissingUser(error, context.grantId)
    }
  },
})

export const updateUserEnabled = defineAdminAction({
  id: 'user_update_enabled',
  title: '更新用户启用状态',
  description: '启用或停用授权范围内的用户并在状态变化时使会话失效。停用最后一名管理员会被拒绝',
  permission: 'users.enabled.update',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ userId: userIdInput, enabled: z.boolean() }),
  output: z.strictObject({ user: adminUserResult }),
  async handler(context, { userId, enabled }) {
    requireUserScope(context.userScope, userId)
    try {
      return await updateAdminUser(context.env, userId, { enabled }, userAudit(context))
    } catch (error) {
      rethrowMissingUser(error, context.grantId)
    }
  },
})

export const recycleUser = defineAdminAction({
  id: 'user_recycle',
  title: '将用户移入回收站',
  description: '软删除授权范围内的用户并使其会话失效。最后一名管理员不能删除',
  permission: 'users.recycle',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ userId: userIdInput }),
  output: z.strictObject({ user: publicUserResult }),
  async handler(context, { userId }) {
    requireUserScope(context.userScope, userId)
    try {
      return await recycleAdminUser(context.env, userId, userAudit(context))
    } catch (error) {
      rethrowMissingUser(error, context.grantId)
    }
  },
})

export const restoreUser = defineAdminAction({
  id: 'user_restore',
  title: '从回收站恢复用户',
  description: '恢复授权范围内、已在回收站中的用户，并使其当前会话失效',
  permission: 'users.restore',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ userId: userIdInput }),
  output: z.strictObject({ user: publicUserResult }),
  async handler(context, { userId }) {
    requireUserScope(context.userScope, userId)
    try {
      return await restoreAdminUser(context.env, userId, userAudit(context))
    } catch (error) {
      rethrowMissingUser(error, context.grantId)
    }
  },
})

export const listUserPermissions = defineAdminAction({
  id: 'users_permissions_list',
  title: '查看用户权限',
  description: '读取授权范围内用户的权限覆盖、默认值和生效结果',
  permission: 'users.permissions.read',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ userId: userIdInput }),
  output: permissionsResult,
  async handler(context, { userId }) {
    requireUserScope(context.userScope, userId)
    try {
      return await readUserPermissions(context.env.DB, userId)
    } catch (error) {
      rethrowMissingUser(error, context.grantId)
    }
  },
})

export const updateUserPermissions = defineAdminAction({
  id: 'users_permissions_update',
  title: '更新用户权限',
  description: '按当前版本更新授权范围内用户的权限覆盖。账户数据位于数据库后可用',
  permission: 'users.permissions.update',
  risk: 'write',
  retry: 'safe',
  input: permissionUpdateSchema.extend({ userId: userIdInput }),
  output: permissionsResult,
  async handler(context, { userId, ...input }) {
    requireUserScope(context.userScope, userId)
    try {
      return await saveAdminUserPermissions(context.env, userId, input, userAudit(context))
    } catch (error) {
      rethrowMissingUser(error, context.grantId)
    }
  },
})

export const readUserDetail = defineAdminAction({
  id: 'user_detail',
  title: '查看用户详情',
  description: '读取授权范围内单个用户的账户状态和活跃套餐数量',
  permission: 'users.detail',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ userId: z.string().min(1).max(512) }),
  output: z.strictObject({
    user: z.strictObject({
      id: z.string(),
      username: z.string(),
      role: z.enum(['admin', 'user']),
      enabled: z.boolean(),
      subscriptionCount: z.number().int().nonnegative(),
    }),
  }),
  async handler({ env, userScope, grantId, capture, webInput }, { userId }) {
    if (userScope !== 'all' && !userScope.includes(userId)) throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
    try {
      const detail = await readAdminUserDetail(env, !grantId && typeof webInput === 'string' ? webInput : userId)
      if (!grantId) capture?.(detail)
      const { user: { id, username, role, enabled, subscriptionCount } } = detail
      return { user: { id, username, role, enabled, subscriptionCount } }
    } catch (error) {
      if (grantId && error instanceof ApiError && error.status === 404) throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
      throw error
    }
  },
})

const passwordReference = z.strictObject({
  userId: userIdInput,
  passwordRef: z.uuid(),
  passwordHash: z.string().regex(/^[a-f0-9]{64}$/),
})

function passwordHandler(action: 'users_password' | 'users_reset_password') {
  return async (context: ActionContext, input: z.infer<typeof passwordReference>) => {
    requireUserScope(context.userScope, input.userId)
    const password = await takePasswordMaterial(context.env, { ...input, actionId: action })
    try {
      return await applyUserPassword(context.env, input.userId, password, {
        actorId: context.principal.id,
        action,
        detail: planAudit(context),
      })
    } catch (error) {
      rethrowMissingUser(error, context.grantId)
    }
  }
}

export const usersPassword = defineAdminAction({
  id: 'users_password',
  title: '设置用户密码',
  description: '用面板一次性录入产生的短时引用设置用户密码。明文不进入工具参数',
  permission: 'users.password',
  risk: 'write',
  retry: 'safe',
  input: passwordReference,
  output: z.strictObject({ user: publicUserResult }),
  handler: passwordHandler('users_password'),
})

export const usersResetPassword = defineAdminAction({
  id: 'users_reset_password',
  title: '重置用户密码',
  description: '用面板一次性录入产生的短时引用重置用户密码。网页仍返回一次性密码，委托结果只含用户对象',
  permission: 'users.password.reset',
  risk: 'write',
  retry: 'safe',
  input: passwordReference,
  output: z.strictObject({ user: publicUserResult }),
  handler: passwordHandler('users_reset_password'),
})

export {
  invitationsList, invitationsCreate, invitationsDelete, invitationsDeletePermanent, invitesList, invitesCreate, invitesDelete,
  emailDomainsList, emailDomainsCreate, emailDomainsDelete, registrationList, registrationUpdate, domainRestrictionUpdate,
} from './registration-actions.js'

export { mailTestCreate } from './mail-test-action.js'
