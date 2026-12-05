import type { ActionContext } from '../admin/actions/registry.js'
import { apiError } from '../platform/api-error.js'
import { activeGrant, activePlanGuard, approvalAddress, requestDigest } from '../plans/admin-runtime.js'
import { planBatchAborted, requireInBatch } from '../plans/service.js'
import { z } from 'zod'

export const siteApprovalResult = z.object({
  approvalId: z.uuid(), approvalUrl: z.string(), expiresAt: z.number(), impact: z.string(),
})

export const siteApprovalActions = new Set([
  'site_maintenance_update', 'system_domains_configuration_update', 'system_domains_retire_create',
])

export async function siteApproval(
  context: ActionContext,
  action: string,
  version: string,
  parameters: Record<string, unknown>,
  impact: string,
  approvalId?: string,
) {
  const statements: D1PreparedStatement[] = []
  if (!context.grantId) return { statements }
  const { env: { DB: db }, principal, grantId, grantRevision } = context
  const grant = await activeGrant(db, grantId, grantRevision)
  const digest = await requestDigest(parameters)
  const now = Date.now()
  if (approvalId === undefined) {
    const id = crypto.randomUUID()
    const expiresAt = now + 5 * 60_000
    await db.prepare(`INSERT INTO mcp_approvals
      (id, grant_id, action_id, target_id, parameter_digest, target_version, grant_revision, expires_at, snapshot_json)
      VALUES (?, ?, ?, 'default', ?, ?, ?, ?, ?)`)
      .bind(id, grantId, action, digest, version, grantRevision, expiresAt, JSON.stringify({ parameters, impact })).run()
    return { statements, preview: { approvalId: id, approvalUrl: approvalAddress(grant.resource, id), expiresAt, impact } }
  }
  const consume = db.prepare(`UPDATE mcp_approvals SET consumed_at=?
    WHERE id=? AND grant_id=? AND action_id=? AND parameter_digest=? AND target_version=? AND grant_revision=?
    AND approved_by=? AND consumed_at IS NULL AND expires_at>?
    AND EXISTS (SELECT 1 FROM mcp_grants g WHERE g.id=grant_id AND g.admin_id=? AND g.session_version=?
      AND g.revision=grant_revision AND g.revoked_at IS NULL AND g.paused_at IS NULL AND g.expires_at>?)
    AND EXISTS (SELECT 1 FROM system_settings WHERE key='mcp_enabled' AND value='true')`)
    .bind(now, approvalId, grantId, action, digest, version, grantRevision, principal.id, now,
      principal.id, principal.sessionVersion, now)
  return { statements: [...activePlanGuard(context, now), consume, requireInBatch(db, 'changes() = 1')] }
}

export async function commitSiteApproval<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (planBatchAborted(error)) throw apiError(409, 'APPROVAL_EXPIRED', '请重新预览并在面板确认')
    throw error
  }
}
