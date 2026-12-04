import { z } from 'zod'
import { defineAdminAction } from '../admin/actions/registry.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { assignmentInput } from './assignment-input.js'
import type { UserPlanRow } from './repository.js'
import { assignPlan, requireInBatch } from './service.js'

const assignmentResult = z.strictObject({
  assignmentId: z.string(),
  userId: z.string(),
  planId: z.string(),
  startsAt: z.number().int(),
  expiresAt: z.number().int().nullable(),
})

function publicAssignment(row: UserPlanRow): z.infer<typeof assignmentResult> {
  return { assignmentId: row.id, userId: row.user_id, planId: row.plan_id, startsAt: row.starts_at, expiresAt: row.expires_at }
}

export const assignUserPlan = defineAdminAction({
  id: 'user_plan_assign',
  title: '为用户分配套餐',
  description: '新增一条套餐权益。有效期默认从分配时间起算，可指定 startsAt。时间戳使用 Unix 毫秒，durationSeconds 使用秒',
  permission: 'user_plans.assign',
  risk: 'write',
  retry: 'idempotency_key',
  input: z.strictObject({ userId: z.string().min(1).max(512), key: z.uuid(), assignment: assignmentInput }),
  output: assignmentResult,
  async handler({ env, principal, grantId, grantRevision, requestId, userScope, recordActivity }, { userId, key, assignment }) {
    if (userScope !== 'all' && !userScope.includes(userId)) throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
    if (assignment.idempotencyKey !== undefined) throw apiError(400, 'VALIDATION_FAILED', '请使用外层重试键')
    const { planId, ...input } = assignment
    const actionId = 'user_plan_assign'
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([userId, assignment])))
    const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    const { DB: db } = env
    const readResult = async () => {
      const row = await db.prepare(`SELECT request_digest, result FROM mcp_idempotency
        WHERE grant_id=? AND action_id=? AND request_key=?`).bind(grantId, actionId, key)
        .first<{ request_digest: string; result: string }>()
      if (!row) return null
      if (row.request_digest !== fingerprint) throw apiError(409, 'IDEMPOTENCY_CONFLICT', '重试键已用于不同参数')
      return assignmentResult.parse(JSON.parse(row.result))
    }
    const previous = await readResult()
    if (previous) return previous
    const now = Date.now()
    try {
      const created = await assignPlan(env, userId, planId, input, principal.id, now, recordActivity, {
        auditDetail: { source: 'mcp', grantId, requestId },
        statements: (row) => [
          requireInBatch(db, `EXISTS (SELECT 1 FROM mcp_grants WHERE id=? AND revision=?
            AND revoked_at IS NULL AND paused_at IS NULL AND expires_at>?)
            AND EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND enabled=1 AND deleted_at IS NULL AND session_version=?)
            AND EXISTS (SELECT 1 FROM system_settings WHERE key='mcp_enabled' AND value='true')`,
          grantId, grantRevision, now, principal.id, principal.sessionVersion),
          db.prepare(`INSERT INTO mcp_idempotency
          (grant_id, action_id, request_key, request_digest, result, expires_at) VALUES (?, ?, ?, ?, ?, ?)`)
          .bind(grantId, actionId, key, fingerprint, JSON.stringify(publicAssignment(row)), now + 86_400_000)],
      })
      return publicAssignment(created.instance)
    } catch (error) {
      const replay = await readResult()
      if (replay) return replay
      if (error instanceof ApiError && error.status === 404) throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
      if (error instanceof ApiError && error.status === 400) throw apiError(400, 'VALIDATION_FAILED', '操作参数无效')
      throw error
    }
  },
})
