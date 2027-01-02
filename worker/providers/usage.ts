import type { OverviewProviderUsage } from '../../shared/admin-overview.js'
import { deliveryStorageMissing } from './delivery-cache.js'

const reserved = "(s.status IN ('pending','provisioning','active','paused') OR (s.status IN ('expired','failed') AND s.network_number IS NOT NULL))"
const unitCost = 'CAST(p.monthly_cost_cents AS REAL) / NULLIF(f.filled, 0)'
const filledSlots = `SELECT pool_id, count(*) AS filled FROM provider_slots s
  WHERE ${reserved} GROUP BY pool_id`

export function recordProviderUsage(db: D1Database, jobId: string, slotId: string, usedBytes: number,
  actualCostCents: number, now: number) {
  return [
    db.prepare(`INSERT INTO provider_usage_snapshots(id,slot_id,pool_id,used_bytes,cost_cents,captured_at)
      SELECT ?, s.id, s.pool_id, ?, CASE WHEN p.billing_mode='payg' THEN ? ELSE COALESCE(${unitCost}, 0) END, ?
      FROM provider_slots s JOIN provider_pools p ON p.id=s.pool_id
      LEFT JOIN (${filledSlots}) f ON f.pool_id=p.id WHERE s.id=?`)
      .bind(jobId, usedBytes, actualCostCents, now, slotId),
    db.prepare(`UPDATE provider_slots SET used_bytes=?, cost_cents=
      (SELECT cost_cents FROM provider_usage_snapshots WHERE id=?), last_synced_at=? WHERE id=?`)
      .bind(usedBytes, jobId, new Date(now).toISOString(), slotId),
    db.prepare(`UPDATE provider_pools SET used_bytes=(SELECT SUM(used_bytes) FROM provider_slots WHERE pool_id=provider_pools.id)
      WHERE id=(SELECT pool_id FROM provider_slots WHERE id=?)`).bind(slotId),
  ]
}

export async function readProviderUsage(db: D1Database) {
  try {
    const [pools, slots] = await db.batch([
      db.prepare(`SELECT p.id AS poolId, COALESCE(f.filled * 1.0 / NULLIF(p.slot_capacity, 0),0) AS fillRate,
        p.used_bytes AS usedBytes, CASE WHEN p.billing_mode='payg'
          THEN COALESCE((SELECT SUM(cost_cents) FROM provider_slots WHERE pool_id=p.id),0)
          ELSE p.monthly_cost_cents END AS costCents
        FROM provider_pools p LEFT JOIN (${filledSlots}) f ON f.pool_id=p.id ORDER BY p.id`),
      db.prepare(`SELECT s.id AS slotId, s.pool_id AS poolId, s.used_bytes AS usedBytes,
        CASE WHEN p.billing_mode='payg' THEN s.cost_cents
          WHEN ${reserved} THEN COALESCE(${unitCost},0) ELSE 0 END AS costCents
        FROM provider_slots s JOIN provider_pools p ON p.id=s.pool_id
        LEFT JOIN (${filledSlots}) f ON f.pool_id=p.id ORDER BY s.id`),
    ])
    return { pools: pools.results, slots: slots.results }
  } catch (error) {
    if (deliveryStorageMissing(error)) return { pools: [], slots: [] }
    throw error
  }
}

export type SubscriptionProviderUsage = {
  usedBytes: number
  quotaBytes: number | null
  capturedAt: number | null
}

export async function readSubscriptionProviderUsage(db: D1Database, userId: string, instanceIds: string[]) {
  if (!instanceIds.length) return new Map<string, SubscriptionProviderUsage>()
  try {
    const rows = await db.prepare(`SELECT user_plan_instance_id AS instanceId, SUM(used_bytes) AS usedBytes,
      CASE WHEN MIN(traffic_quota_bytes)>0 THEN SUM(traffic_quota_bytes) END AS quotaBytes,
      MAX((SELECT MAX(captured_at) FROM provider_usage_snapshots WHERE slot_id=s.id)) AS capturedAt
      FROM provider_slots s WHERE user_id=? AND status IN ('active','paused','expired')
      AND user_plan_instance_id IN (SELECT value FROM json_each(?)) GROUP BY user_plan_instance_id`)
      .bind(userId, JSON.stringify(instanceIds)).all<SubscriptionProviderUsage & { instanceId: string }>()
    return new Map(rows.results.map(({ instanceId, ...usage }) => [instanceId, usage]))
  } catch (error) {
    if (deliveryStorageMissing(error)) return new Map<string, SubscriptionProviderUsage>()
    throw error
  }
}

export function readProviderUsageOverview(db: D1Database) {
  // A snapshot is cumulative for its slot. Count only its latest observation.
  return db.prepare(`SELECT sum(x.used_bytes) AS usedBytes,
      CASE WHEN min(s.traffic_quota_bytes)>0 THEN sum(s.traffic_quota_bytes) END AS quotaBytes,
      count(*) AS measuredSlots, max(x.captured_at) AS latestCapturedAt
    FROM provider_slots s JOIN provider_usage_snapshots x ON x.id=(
      SELECT id FROM provider_usage_snapshots WHERE slot_id=s.id
      ORDER BY captured_at DESC, id DESC LIMIT 1)
    WHERE s.status IN ('active','paused','expired')
    HAVING count(*)>0`).first<OverviewProviderUsage>()
}
