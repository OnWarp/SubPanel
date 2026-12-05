import type { ActionContext } from '../admin/actions/registry.js'
import { apiError } from '../platform/api-error.js'
import { activeGrant, activePlanGuard, approvalAddress, requestDigest } from '../plans/admin-runtime.js'
import { planBatchAborted, requireInBatch } from '../plans/service.js'
import { hasSiteSettingsTable } from '../site/settings-service.js'
import type { DomainKind } from './domain-service.js'

export const domainApprovalPermissions = {
  system_domains_primary_create: 'domains.primary',
  system_domains_delete: 'domains.delete',
  system_domains_update: 'domains.update',
  site_settings_update: 'site_settings.write',
}
type ActionId = keyof typeof domainApprovalPermissions
type Target = { purpose: DomainKind; id: string }

export function isDomainApproval(action: string): action is ActionId {
  return Object.hasOwn(domainApprovalPermissions, action)
}

async function snapshot(db: D1Database, targets: Target[]) {
  // Compare the deployment revision, persisted settings version and complete
  // binding state for each affected purpose, including its previous primary.
  const siteVersion = await hasSiteSettingsTable(db)
    ? "(SELECT version FROM site_settings WHERE id='default')" : 'NULL'
  const sql = `SELECT json_array(${siteVersion},
    (SELECT value FROM system_settings WHERE key='domain_gate_revision'),
    (SELECT value FROM system_settings WHERE key='domain_restriction_enabled'),
    (SELECT json_group_array(json_array(id, hostname, purpose, enabled, is_primary,
      verification_status, verified_at, binding_version, domain_version))
    FROM (SELECT b.id, d.hostname, b.purpose, b.enabled, b.is_primary,
        d.verification_status, d.verified_at, b.updated_at AS binding_version, d.updated_at AS domain_version
      FROM domain_bindings b JOIN domains d ON d.id=b.domain_id
      JOIN json_each(?) t ON b.purpose=json_extract(t.value,'$.purpose')
      WHERE b.id=json_extract(t.value,'$.id') OR b.is_primary=1
      ORDER BY b.purpose,b.id)))`
  return { sql, binding: JSON.stringify(targets) }
}

export async function domainApproval(context: ActionContext, action: ActionId, params: unknown,
  targets: Target[], approvalId?: string) {
  const { DB: db } = context.env
  const grant = await activeGrant(db, context.grantId, context.grantRevision)
  const { sql, binding } = await snapshot(db, targets)
  const digest = await requestDigest(params)
  const now = Date.now()
  if (!approvalId) {
    const id = crypto.randomUUID()
    const expiresAt = now + 600_000
    await db.prepare(`INSERT INTO mcp_approvals
      (id,grant_id,action_id,target_id,parameter_digest,target_version,grant_revision,expires_at,snapshot_json)
      SELECT ?,?,?,?, ?, (${sql}), ?, ?, ?`)
      .bind(id, context.grantId, action, targets[0].id, digest, binding, grant.revision, expiresAt, binding).run()
    return { preview: { state: 'approval_required' as const, approvalId: id,
      approvalUrl: approvalAddress(grant.resource, id), expiresAt, targets } }
  }
  return { statements: [
    ...activePlanGuard(context, now),
    db.prepare(`UPDATE mcp_approvals SET consumed_at=?
      WHERE id=? AND action_id=? AND grant_id=? AND grant_revision=? AND parameter_digest=?
      AND approved_by=? AND consumed_at IS NULL AND expires_at>?
      AND snapshot_json=? AND target_version=(${sql})`)
      .bind(now, approvalId, action, context.grantId, grant.revision, digest,
        context.principal.id, now, binding, binding),
    requireInBatch(db, 'changes()=1'),
  ] }
}

export async function confirmDomainApproval(db: D1Database, id: string, action: ActionId,
  actor: { id: string; sessionVersion: number }) {
  const row = await db.prepare('SELECT snapshot_json FROM mcp_approvals WHERE id=? AND action_id=?')
    .bind(id, action).first<{ snapshot_json: string | null }>()
  if (!row?.snapshot_json) throw invalidApproval()
  const { sql, binding } = await snapshot(db, JSON.parse(row.snapshot_json) as Target[])
  const now = Date.now()
  const result = await db.prepare(`UPDATE mcp_approvals SET approved_at=?,approved_by=?
    WHERE id=? AND action_id=? AND approved_at IS NULL AND consumed_at IS NULL AND expires_at>?
    AND target_version=(${sql})
    AND EXISTS (SELECT 1 FROM mcp_grants g WHERE g.id=grant_id AND g.admin_id=? AND g.session_version=?
      AND g.revision=grant_revision AND g.revoked_at IS NULL AND g.paused_at IS NULL AND g.expires_at>?
      AND EXISTS (SELECT 1 FROM json_each(g.permissions) WHERE value=?))
    AND EXISTS (SELECT 1 FROM system_settings WHERE key='mcp_enabled' AND value='true')`)
    .bind(now, actor.id, id, action, now, binding, actor.id, actor.sessionVersion, now, domainApprovalPermissions[action]).run()
  if (!result.meta.changes) throw invalidApproval()
}

function invalidApproval() {
  return apiError(409, 'APPROVAL_EXPIRED', '审批失效，请重新预览')
}

export async function applyDomainApproval<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (planBatchAborted(error)) throw invalidApproval()
    throw error
  }
}
