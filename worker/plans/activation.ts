import { auditStatement } from '../admin/audit.js'
import { apiError } from '../platform/api-error.js'
import { regions } from '../providers/pools/model.js'
import { insertJob } from '../providers/pools/queue.js'
import { allocateInstance, DistributionFailure, readPlanTemplates } from './distribution.js'
import { limitPlanOperation } from './redeem-limits.js'
import { planBatchAborted, requireInBatch } from './service.js'

const unavailable = () => apiError(409, 'INSTANCE_UNAVAILABLE', '此套餐无法激活')

type ActivateOptions = { regionPreference?: string; nearRegion?: string; now?: number }

// The region chosen at activation goes through the same allocation engine as
// grants and redemption: no live slot yet allocates in the chosen region, a
// live slot in another region queues the existing migrate task, and a static
// plan (no template, no region picker in the UI) ignores the preference.
async function supplyStatements(db: D1Database, userId: string, instanceId: string, planId: string,
  expiresAt: number | null, options: ActivateOptions, now: number): Promise<D1PreparedStatement[]> {
  const template = (await readPlanTemplates(db, [planId])).get(planId)
  if (!template) return []
  const region = options.regionPreference || undefined
  if (region && !regions(template).includes(region)) {
    throw new DistributionFailure('invalid_region', instanceId, region)
  }
  const slot = await db.prepare(`SELECT id, pool_id, region, status FROM provider_slots
    WHERE user_plan_instance_id=? AND status IN ('pending','provisioning','active','paused')
    ORDER BY created_at DESC, id DESC LIMIT 1`).bind(instanceId)
    .first<{ id: string; pool_id: string; region: string; status: string }>()
  if (!slot) {
    return allocateInstance(db, {
      userId, planId, regionPreference: region, nearRegion: options.nearRegion,
      source: 'activate', instanceId, expiresAt, actor: userId, now,
    })
  }
  if (!region || region === slot.region) return []
  const account = await db.prepare('SELECT auto_provision_enabled FROM provider_accounts WHERE id=?')
    .bind(template.provider_account_id).first<{ auto_provision_enabled: number }>()
  if (!account?.auto_provision_enabled) throw new DistributionFailure('auto_provision_off', instanceId, region)
  if (slot.status !== 'active') throw new DistributionFailure('no_stock', instanceId, region)
  const jobId = crypto.randomUUID()
  return [
    requireInBatch(db, `EXISTS (SELECT 1 FROM provider_slots WHERE id=? AND status='active' AND region<>?)
      AND NOT EXISTS (SELECT 1 FROM provider_jobs WHERE slot_id=? AND status IN ('queued','running'))`,
    slot.id, region, slot.id),
    insertJob(db, { id: jobId, kind: 'migrate_slot', slotId: slot.id, poolId: slot.pool_id, key: jobId,
      payload: { request: JSON.stringify([region]), region }, now: new Date(now).toISOString() }),
  ]
}

export async function activateInstance(db: D1Database, userId: string, id: string, key: string,
  options: ActivateOptions | number = {}) {
  const opts = typeof options === 'number' ? { now: options } : options
  const now = opts.now ?? Date.now()
  await limitPlanOperation(db, userId, 'activation')
  const read = () => db.prepare(`SELECT i.plan_id, i.expires_at, a.deadline_at, a.activated_at, a.redemption_id,
    EXISTS (SELECT 1 FROM p5_instance_activations used
      WHERE used.user_id=i.user_id AND used.activation_request_id=? AND used.instance_id<>i.id) AS key_used
    FROM user_plans i JOIN plan_definitions p ON p.id=i.plan_id
    LEFT JOIN p5_instance_activations a ON a.instance_id=i.id
    WHERE i.id=? AND i.user_id=? AND (p.owner_user_id IS NULL OR p.owner_user_id=i.user_id)`)
    .bind(key, id, userId).first<{
      plan_id: string; expires_at: number | null; deadline_at: number | null; activated_at: number | null; redemption_id: string | null; key_used: number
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
  const supply = await supplyStatements(db, userId, id, row.plan_id, row.expires_at, opts, now)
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
      ...supply,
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
