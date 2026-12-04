import { auditStatement } from '../admin/audit.js'
import { planBatchAborted, requireInBatch } from '../plans/service.js'
import { tokenDigest } from '../mcp/oauth.js'
import { decodeCursor, encodeCursor } from '../platform/cursor.js'
import { apiError } from '../platform/api-error.js'
import { preparePurgeUserFromD1 } from './d1-repository.js'
import { accountsUseD1, findAccountUserById } from './repository.js'
import { z } from 'zod'
import { defineAdminAction } from '../admin/actions/registry.js'
import { searchAdminUsers } from './admin-search.js'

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
  async handler({ env, userScope }, { page, pageSize, cursor, ...filters }) {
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
