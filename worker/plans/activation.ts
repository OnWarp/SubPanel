import { auditStatement } from '../admin/audit.js'
import { apiError } from '../platform/api-error.js'
import { limitPlanOperation } from './redeem-limits.js'
import { planBatchAborted, requireInBatch } from './service.js'

const unavailable = () => apiError(409, 'INSTANCE_UNAVAILABLE', '此套餐无法激活')

export async function activateInstance(db: D1Database, userId: string, id: string, key: string, now = Date.now()) {
  await limitPlanOperation(db, userId, 'activation')
  const read = () => db.prepare(`SELECT i.expires_at, a.deadline_at, a.activated_at, a.redemption_id,
    EXISTS (SELECT 1 FROM p5_instance_activations used
      WHERE used.user_id=i.user_id AND used.activation_request_id=? AND used.instance_id<>i.id) AS key_used
    FROM user_plans i JOIN plan_definitions p ON p.id=i.plan_id
    LEFT JOIN p5_instance_activations a ON a.instance_id=i.id
    WHERE i.id=? AND i.user_id=? AND (p.owner_user_id IS NULL OR p.owner_user_id=i.user_id)`)
    .bind(key, id, userId).first<{
      expires_at: number | null; deadline_at: number | null; activated_at: number | null; redemption_id: string | null; key_used: number
    }>()
  const response = (activatedAt: number, expiresAt: number | null) =>
    ({ activatedAt, expiresAt, activationStatus: 'activated' as const })
  const check = (row: Awaited<ReturnType<typeof read>>) => {
    if (!row) throw apiError(404, 'INSTANCE_NOT_FOUND', '套餐实例不存在')
    if (row.deadline_at === null || row.key_used) throw unavailable()
    if (row.activated_at === null && (now >= row.deadline_at || (row.expires_at !== null && now >= row.expires_at))) {
      throw apiError(409, 'ACTIVATION_EXPIRED', '激活期限已过')
    }
    return row
  }
  const row = check(await read())
  if (row.activated_at !== null) return response(row.activated_at, row.expires_at)
  const stamp = new Date(now).toISOString()
  try {
    await db.batch([
      requireInBatch(db, `NOT EXISTS (SELECT 1 FROM p5_instance_activations
        WHERE user_id=? AND activation_request_id=? AND instance_id<>?)`, userId, key, id),
      db.prepare(`UPDATE p5_instance_activations SET activated_at=?, activation_request_id=?
        WHERE instance_id=? AND user_id=? AND activated_at IS NULL AND created_at<=? AND deadline_at>?
        AND EXISTS (SELECT 1 FROM users WHERE id=? AND enabled=1 AND deleted_at IS NULL)
        AND EXISTS (SELECT 1 FROM user_plans i JOIN plan_definitions p ON p.id=i.plan_id
          WHERE i.id=? AND i.status='active' AND i.starts_at<=? AND (i.expires_at IS NULL OR i.expires_at>?)
          AND i.expires_at IS ? AND p.enabled=1 AND (p.owner_user_id IS NULL OR p.owner_user_id=i.user_id))`)
        .bind(now, key, id, userId, now, now, userId, id, now, now, row.expires_at),
      requireInBatch(db, 'changes()=1'),
      db.prepare('UPDATE user_plans SET version=version+1,updated_at=? WHERE id=?').bind(stamp, id),
      auditStatement(db, userId, 'plan.instance.activate', 'user_plan', id,
        { requestId: key, redemptionId: row.redemption_id, activatedAt: now }, stamp),
    ])
  } catch (error) {
    if (!planBatchAborted(error)) throw error
    const latest = check(await read())
    if (latest.activated_at !== null) return response(latest.activated_at, latest.expires_at)
    throw unavailable()
  }
  return response(now, row.expires_at)
}
