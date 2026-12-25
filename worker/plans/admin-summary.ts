import type { PlanAssignment, SubscriptionPlanSummary } from '../delivery/plans.js'
import type { PlanDefinitionRow, UserPlanRow } from './repository.js'
import { definitionStatus } from './service.js'

// Keep the historical admin detail DTO while projecting the new plan instance.
export async function getAdminSubscriptionPlanSummary(
  db: D1Database, userId: string, now = Date.now(),
): Promise<SubscriptionPlanSummary> {
  const row = await db.prepare(`SELECT i.*, p.name, p.description, p.duration_seconds,
    p.enabled, p.archived_at, p.source_type, p.remark AS plan_remark, p.created_at AS plan_created_at, p.updated_at AS plan_updated_at
    FROM user_plans i JOIN plan_definitions p ON p.id=i.plan_id
    WHERE i.user_id=?
    ORDER BY (i.status='active' AND p.enabled=1 AND p.archived_at IS NULL
      AND i.starts_at<=? AND (i.expires_at IS NULL OR i.expires_at>?)) DESC,
      i.updated_at DESC, i.id
    LIMIT 1`).bind(userId, now, now).first<UserPlanRow
      & Pick<PlanDefinitionRow, 'name' | 'description' | 'duration_seconds' | 'enabled' | 'archived_at' | 'source_type'>
      & { plan_remark: string | null; plan_created_at: string; plan_updated_at: string }>()
  if (!row) return { state: 'none', current: null, latest: null }

  const members = await db.prepare(`SELECT node_id FROM plan_node_members
    WHERE plan_id=? AND relation='included' ORDER BY position, node_id`)
    .bind(row.plan_id).all<{ node_id: string }>()
  const enabled = definitionStatus(row) === 'enabled'
  const state = row.status === 'revoked' ? 'revoked'
    : row.status === 'paused' || !enabled ? 'disabled'
      : row.starts_at > now ? 'pending'
        : row.expires_at !== null && row.expires_at <= now ? 'expired' : 'active'
  const metadata = migratedPlanMetadata(row.source_type, row.plan_remark)
  const latest: PlanAssignment = {
    id: row.id, userId, planId: row.plan_id,
    startsAt: new Date(row.starts_at).toISOString(),
    expiresAt: row.expires_at === null ? null : new Date(row.expires_at).toISOString(),
    status: row.status === 'revoked' ? 'revoked' : 'active',
    source: row.source === 'trial' ? 'trial' : 'admin',
    note: row.remark ?? '',
    createdAt: row.created_at, updatedAt: row.updated_at,
    plan: {
      id: row.plan_id, name: row.name, description: row.description,
      durationDays: row.duration_seconds === null ? 0 : Math.ceil(row.duration_seconds / 86400),
      nodeIds: members.results.map(({ node_id }) => node_id),
      ...metadata, enabled,
      createdAt: row.plan_created_at, updatedAt: row.plan_updated_at,
    },
  }
  return { state, current: state === 'active' ? latest : null, latest }
}

function migratedPlanMetadata(source: PlanDefinitionRow['source_type'], remark: string | null) {
  let metadata: Record<string, unknown> = {}
  if (source && remark) {
    try {
      const value: unknown = JSON.parse(remark)
      if (value && typeof value === 'object') metadata = value as Record<string, unknown>
    } catch { /* Migration metadata may have been replaced by a plain-text remark. */ }
  }
  const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0
  return {
    trafficGb: source === 'template' ? number(metadata.old_quota_bytes) / 1024 ** 3 : number(metadata.old_traffic_gb),
    speedLimitMbps: number(metadata.old_speed_limit_mbps),
    deviceLimit: number(metadata.old_device_limit),
    sortOrder: number(metadata.old_sort_order),
  }
}
