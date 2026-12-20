import type { ActionContext } from '../admin/actions/registry.js'
import { apiError } from '../platform/api-error.js'
import { activeGrant, activePlanGuard, approvalAddress, requestDigest } from '../plans/admin-runtime.js'
import { requireInBatch } from '../plans/service.js'
import { readClientApps } from './service.js'

export const clientAppDeleteActionId = 'client_apps_delete'
export const clientAppDeletePermission = 'content.client_apps.write'

const liveTarget = `EXISTS (SELECT 1 FROM client_apps WHERE id=mcp_approvals.target_id
  AND updated_at=mcp_approvals.target_version)`

/**
 * Delete is the high-impact action here: a delegated delete first returns a
 * panel approval, and the administrator confirms it in the console before the
 * same call is repeated with the approval id.
 */
export async function openClientAppDeleteApproval(context: ActionContext, id: string) {
  const grant = await activeGrant(context.env.DB, context.grantId, context.grantRevision)
  const app = (await readClientApps(context.env.DB)).find(item => item.id === id)
  if (!app) throw apiError(404, 'CLIENT_APP_NOT_FOUND', '客户端不存在')
  const approvalId = crypto.randomUUID()
  const expiresAt = Date.now() + 600_000
  await context.env.DB.prepare(`INSERT INTO mcp_approvals
    (id, grant_id, action_id, target_id, parameter_digest, target_version, grant_revision, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(approvalId, context.grantId, clientAppDeleteActionId, id,
    await requestDigest({ id }), app.updatedAt, grant.revision, expiresAt).run()
  return { approvalId, approvalUrl: approvalAddress(grant.resource, approvalId), expiresAt }
}

/** Marks a pending approval as confirmed; the panel approval endpoint calls this. */
export async function confirmClientAppDelete(db: D1Database, approvalId: string, actor: { id: string, sessionVersion: number }) {
  const now = Date.now()
  const result = await db.prepare(`UPDATE mcp_approvals SET approved_at=?, approved_by=?
    WHERE id=? AND action_id=? AND approved_at IS NULL AND consumed_at IS NULL AND expires_at>?
    AND ${liveTarget}
    AND EXISTS (SELECT 1 FROM mcp_grants g WHERE g.id=grant_id AND g.admin_id=? AND g.session_version=?
      AND g.revision=grant_revision AND g.revoked_at IS NULL AND g.paused_at IS NULL AND g.expires_at>?
      AND EXISTS (SELECT 1 FROM json_each(g.permissions) WHERE value=?))
    AND EXISTS (SELECT 1 FROM system_settings WHERE key='mcp_enabled' AND value='true')`)
    .bind(now, actor.id, approvalId, clientAppDeleteActionId, now, actor.id, actor.sessionVersion, now,
      clientAppDeletePermission).run()
  if (!result.meta.changes) throw apiError(409, 'APPROVAL_EXPIRED', '审批已失效，请重新预览')
}

/** Consumed inside the delete batch, so an expired approval deletes nothing. */
export async function consumeClientAppDeleteApproval(context: ActionContext, id: string, approvalId: string) {
  const { DB: db } = context.env
  const now = Date.now()
  const digest = await requestDigest({ id })
  return [
    ...activePlanGuard(context, now),
    db.prepare(`UPDATE mcp_approvals SET consumed_at=?
      WHERE id=? AND grant_id=? AND grant_revision=? AND action_id=? AND target_id=? AND parameter_digest=?
      AND approved_at IS NOT NULL AND approved_by=? AND consumed_at IS NULL AND expires_at>? AND ${liveTarget}`)
      .bind(now, approvalId, context.grantId, context.grantRevision, clientAppDeleteActionId, id, digest,
        context.principal.id, now),
    requireInBatch(db, 'changes()=1'),
  ]
}
