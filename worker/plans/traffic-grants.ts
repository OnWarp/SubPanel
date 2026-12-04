import { auditStatement } from '../admin/audit.js'
import { apiError } from '../platform/api-error.js'
import { limitPlanOperation } from './redeem-limits.js'
import { planBatchAborted, requireInBatch } from './service.js'
import { snapshotConfig } from './snapshots.js'

export const openTrafficBytes = (instance: string) => `(SELECT coalesce(sum(g.bytes),0)
  FROM p5_traffic_grants g WHERE g.instance_id=${instance} AND g.revoked_at IS NULL AND g.closed_at IS NULL)`

export function trafficQuota(configJson: string | null, existing: number, added: number) {
  const config = snapshotConfig(configJson)
  if (config?.quotaKind === 'unlimited') throw apiError(409, 'QUOTA_UNLIMITED', '此套餐额度不限')
  if (config?.quotaKind !== 'finite' || config.quotaBytes === null) {
    throw apiError(409, 'QUOTA_UNKNOWN', '此套餐的基础额度无法核实')
  }
  const beforeQuotaBytes = config.quotaBytes + existing
  const quotaBytes = beforeQuotaBytes + added
  if (!Number.isSafeInteger(quotaBytes)) throw apiError(409, 'QUOTA_LIMIT', '加额后超出额度上限')
  return { beforeQuotaBytes, quotaBytes }
}

export type TrafficLedger = {
  quotaKind: 'finite' | 'unlimited' | 'unknown'
  quotaBytes: number | null
  trafficGrants: { id: string; bytes: number; grantedAt: number; revokedAt: number | null; closedAt: number | null; effective: boolean }[]
}

export async function readTrafficLedgers(db: D1Database, userId: string, instances: { id: string; effective: boolean }[]) {
  const ledgers = new Map<string, TrafficLedger>()
  if (!instances.length) return ledgers
  const { results } = await db.prepare(`SELECT i.id AS instanceId, s.config_json,
    g.id,g.bytes,g.granted_at AS grantedAt,g.revoked_at AS revokedAt,g.closed_at AS closedAt
    FROM user_plans i LEFT JOIN p5_plan_snapshots s ON s.id=i.p5_snapshot_id AND s.plan_id=i.plan_id
    LEFT JOIN p5_traffic_grants g ON g.instance_id=i.id
    WHERE i.user_id=? AND i.id IN (SELECT value FROM json_each(?)) ORDER BY i.id,g.granted_at,g.id`)
    .bind(userId, JSON.stringify(instances.map(instance => instance.id)))
    .all<{ instanceId: string; config_json: string | null; id: string | null; bytes: number;
      grantedAt: number; revokedAt: number | null; closedAt: number | null }>()
  const effective = new Set(instances.filter(instance => instance.effective).map(instance => instance.id))
  for (const { instanceId, config_json, id, bytes, grantedAt, revokedAt, closedAt } of results) {
    let ledger = ledgers.get(instanceId)
    if (!ledger) {
      const quota = snapshotConfig(config_json)
      ledger = { quotaKind: quota?.quotaKind ?? 'unknown',
        quotaBytes: quota?.quotaKind === 'finite' ? quota.quotaBytes : null, trafficGrants: [] }
      ledgers.set(instanceId, ledger)
    }
    if (id !== null) {
      const active = effective.has(instanceId) && revokedAt === null && closedAt === null
      ledger.trafficGrants.push({ id, bytes, grantedAt, revokedAt, closedAt, effective: active })
      if (active && ledger.quotaBytes !== null) ledger.quotaBytes += bytes
    }
  }
  return ledgers
}

export async function revokeTrafficGrant(db: D1Database, id: string, actor: string, key: string, reason: string, now = Date.now(),
  extra?: { statements?: D1PreparedStatement[]; auditDetail?: Record<string, unknown> }) {
  await limitPlanOperation(db, actor, 'revoke')
  const read = () => db.prepare(`SELECT id, instance_id AS instanceId, bytes, revoked_at AS revokedAt,
    revoked_by AS revokedBy, revoke_reason AS revokeReason, closed_at AS closedAt FROM p5_traffic_grants WHERE id=?`)
    .bind(id).first<{ id: string; instanceId: string; bytes: number; revokedAt: number | null; revokedBy: string | null; revokeReason: string | null; closedAt: number | null }>()
  const replay = async () => {
    const saved = await db.prepare('SELECT grant_id,actor_id,reason FROM p5_traffic_revocations WHERE idempotency_key=?')
      .bind(key).first<{ grant_id: string; actor_id: string; reason: string }>()
    return saved?.grant_id === id && saved.actor_id === actor && saved.reason === reason
  }
  const grant = await read()
  if (!grant) throw apiError(404, 'TRAFFIC_GRANT_NOT_FOUND', '加额记录不存在')
  const conflict = () => apiError(409, 'TRAFFIC_GRANT_CONFLICT', '加额记录已撤销或请求键已使用')
  if (grant.revokedAt !== null) {
    if (await replay()) return grant
    throw conflict()
  }
  const stamp = new Date(now).toISOString()
  try {
    await db.batch([
      requireInBatch(db, `NOT EXISTS (SELECT 1 FROM p5_traffic_revocations WHERE idempotency_key=?)
        AND EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND enabled=1 AND deleted_at IS NULL)`, key, actor),
      db.prepare(`UPDATE p5_traffic_grants SET revoked_at=?,revoked_by=?,revoke_reason=?
        WHERE id=? AND revoked_at IS NULL`).bind(now, actor, reason, id),
      requireInBatch(db, 'changes()=1'),
      db.prepare('INSERT INTO p5_traffic_revocations VALUES (?,?,?,?,?)').bind(key, id, actor, reason, now),
      db.prepare('UPDATE user_plans SET version=version+1,updated_at=? WHERE id=?').bind(stamp, grant.instanceId),
      ...(extra?.statements ?? []),
      auditStatement(db, actor, 'plan.traffic_grant.revoke', 'traffic_grant', id,
        { requestId: key, instanceId: grant.instanceId, bytes: grant.bytes, reason, revokedAt: now, ...extra?.auditDetail }, stamp),
    ])
  } catch (error) {
    if (!planBatchAborted(error)) throw error
    if (!await replay()) throw conflict()
  }
  return (await read())!
}
