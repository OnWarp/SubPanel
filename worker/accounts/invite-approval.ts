import type { ActionContext } from '../admin/actions/registry.js'
import { apiError } from '../platform/api-error.js'
import { activeGrant, activePlanGuard, approvalAddress, requestDigest } from '../plans/admin-runtime.js'
import { requireInBatch } from '../plans/service.js'
import { unusedInviteCondition } from './invite-codes.js'

export const invitePurgeActionId = 'invitations_delete_permanent'
export const invitePurgePermission = 'invitations.delete_permanent'
const version = "json_array(created_at, type, max_uses, expires_at, created_by, disabled, used_count)"

export async function previewInvitePurge(context: ActionContext, id: string) {
  const grant = await activeGrant(context.env.DB, context.grantId, context.grantRevision)
  const target = await context.env.DB.prepare(`SELECT ${version} AS version, (${unusedInviteCondition}) AS eligible
    FROM invite_codes WHERE id=?`).bind(id).first<{ version: string; eligible: number }>()
  if (!target) throw apiError(404, 'OBJECT_NOT_FOUND', '邀请码不存在')
  if (!target.eligible) throw apiError(409, 'VERSION_CONFLICT', '仅可删除已停用且未使用的邀请码')
  const approvalId = crypto.randomUUID()
  const expiresAt = Date.now() + 600_000
  await context.env.DB.prepare(`INSERT INTO mcp_approvals
    (id, grant_id, action_id, target_id, parameter_digest, target_version, grant_revision, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(approvalId, context.grantId, invitePurgeActionId, id,
    await requestDigest({ id }), target.version, grant.revision, expiresAt).run()
  return { approvalId, approvalUrl: approvalAddress(grant.resource, approvalId), expiresAt }
}

const liveTarget = `EXISTS (SELECT 1 FROM invite_codes WHERE id=mcp_approvals.target_id
  AND ${unusedInviteCondition} AND ${version}=mcp_approvals.target_version)`

export async function confirmInvitePurge(db: D1Database, approvalId: string, actor: { id: string; sessionVersion: number }) {
  const now = Date.now()
  const result = await db.prepare(`UPDATE mcp_approvals SET approved_at=?, approved_by=?
    WHERE id=? AND action_id=? AND approved_at IS NULL AND consumed_at IS NULL AND expires_at>?
    AND ${liveTarget}
    AND EXISTS (SELECT 1 FROM mcp_grants g WHERE g.id=grant_id AND g.admin_id=? AND g.session_version=?
      AND g.revision=grant_revision AND g.revoked_at IS NULL AND g.paused_at IS NULL AND g.expires_at>?
      AND EXISTS (SELECT 1 FROM json_each(g.permissions) WHERE value=?))
    AND EXISTS (SELECT 1 FROM system_settings WHERE key='mcp_enabled' AND value='true')`)
    .bind(now, actor.id, approvalId, invitePurgeActionId, now, actor.id, actor.sessionVersion, now, invitePurgePermission).run()
  if (!result.meta.changes) throw apiError(409, 'APPROVAL_EXPIRED', '审批失效，请重新预览')
}

export async function consumeInvitePurge(context: ActionContext, id: string, approvalId: string) {
  const { DB: db } = context.env
  const now = Date.now()
  const digest = await requestDigest({ id })
  return [
    ...activePlanGuard(context, now),
    db.prepare(`UPDATE mcp_approvals SET consumed_at=?
      WHERE id=? AND grant_id=? AND grant_revision=? AND action_id=? AND target_id=? AND parameter_digest=?
      AND approved_at IS NOT NULL AND approved_by=? AND consumed_at IS NULL AND expires_at>? AND ${liveTarget}`)
      .bind(now, approvalId, context.grantId, context.grantRevision, invitePurgeActionId, id, digest, context.principal.id, now),
    requireInBatch(db, 'changes()=1'),
  ]
}
