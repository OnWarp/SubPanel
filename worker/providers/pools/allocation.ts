import { auditStatement } from '../../admin/audit.js'
import { readPlanUser, planUserEnabled } from '../../plans/entitlements.js'
import { commit, requireInBatch } from '../../plans/service.js'
import { ApiError } from '../../platform/api-error.js'
import { conflict, live, missing, poolView, quotaExceeded, readPool, readSlot, readTemplate, regions, reserved, slotView,
  type Pool, type Template } from './model.js'
import { findJob, insertJob } from './queue.js'
import { nearestRegion, plannedAllowance, quotaLimit, rankCandidates } from './scoring.js'

type AllocateInput = { templateId: string; userId: string; userPlanInstanceId?: string; region?: string }
type WriteContext = { db: D1Database; actor: string; requestKey?: string }
const availablePool = "status IN ('active', 'provisioning') AND (cycle_end_at IS NULL OR cycle_end_at>?)"
const availableUser = 'EXISTS (SELECT 1 FROM users WHERE id=? AND enabled=1 AND deleted_at IS NULL)'
const eligibleInstance = `id=? AND user_id=? AND status<>'revoked' AND (? IS NULL OR plan_id=?)
  AND (expires_at IS NULL OR expires_at>?)`

function poolInsert(db: D1Database, template: Template, id: string, key: string, request: string, now: string) {
  const allowance = plannedAllowance(template.slots_per_pool, template.slot_traffic_bytes)
  if (!Number.isSafeInteger(allowance)) throw quotaExceeded()
  const jobId = crypto.randomUUID()
  return {
    allowance, jobId,
    statements: [
      db.prepare(`INSERT INTO provider_pools (id, provider_account_id, template_id, billing_mode, status, slot_capacity,
        allowance_bytes, created_at, updated_at) VALUES (?, ?, ?, ?, 'provisioning', ?, ?, ?, ?)`)
        .bind(id, template.provider_account_id, template.id, template.billing_mode, template.slots_per_pool, allowance, now, now),
      insertJob(db, { id: jobId, kind: 'create_pool', poolId: id, key, payload: { request, poolBudgetCents: template.pool_budget_cents }, now }),
    ],
  }
}

function guardTemplate(db: D1Database, template: Template) {
  return requireInBatch(db, 'EXISTS (SELECT 1 FROM provider_templates WHERE id=? AND enabled=1 AND updated_at=?)',
    template.id, template.updated_at)
}

async function withWriteRetry<T>(write: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await write()
    } catch (error) {
      const race = error instanceof Error && error.message.includes('UNIQUE constraint failed: provider_')
      if (attempt < 2 && (race || error instanceof ApiError && error.code === 'PROVIDER_CONFLICT')) continue
      if (race) throw conflict()
      throw error
    }
  }
}

export function createPool({ db, actor, requestKey }: WriteContext, accountId: string, templateId: string) {
  const poolId = crypto.randomUUID()
  const key = JSON.stringify(['create_pool', accountId, requestKey ?? poolId])
  const request = JSON.stringify([templateId])
  return withWriteRetry(async () => {
    const previous = await findJob(db, key, request)
    if (previous) return { pool: poolView((await readPool(db, previous.pool_id))!), jobId: previous.id }

    const template = await readTemplate(db, templateId)
    if (!template || template.provider_account_id !== accountId) throw missing('template')
    if (!template.enabled) throw conflict()
    const now = new Date().toISOString()
    const { jobId, statements } = poolInsert(db, template, poolId, key, request, now)
    await commit(db, [
      guardTemplate(db, template), ...statements,
      auditStatement(db, actor, 'post.providers.pools', 'provider_pool', poolId, { templateId, jobId }, now),
    ], conflict)
    return { pool: poolView((await readPool(db, poolId))!), jobId }
  })
}

async function pickPool(db: D1Database, template: Template, requested: string | undefined, expiresAt: number | null, now: string, exact?: string) {
  const { results } = await db.prepare(`SELECT p.*, t.candidate_regions AS pool_regions, t.updated_at AS template_updated,
      (SELECT count(*) FROM provider_slots WHERE pool_id=p.id AND ${reserved}) AS slots_used,
      (SELECT COALESCE(sum(traffic_quota_bytes), 0) FROM provider_slots WHERE pool_id=p.id AND ${reserved}) AS reserved_bytes,
      COALESCE((SELECT avg(CASE WHEN expires_at IS NULL THEN CASE WHEN ?1 IS NULL THEN 0 ELSE 36500 END
        WHEN ?1 IS NULL THEN 36500 ELSE abs(julianday(expires_at)-julianday(?1)) END)
        FROM provider_slots WHERE pool_id=p.id AND ${reserved}),
        CASE WHEN p.cycle_end_at IS NOT NULL AND ?1 IS NOT NULL THEN abs(julianday(p.cycle_end_at)-julianday(?1)) ELSE 36500 END) AS expiry_distance
    FROM provider_pools p JOIN provider_templates t ON t.id=p.template_id
    WHERE p.provider_account_id=?2 AND p.status IN ('active', 'provisioning') AND (p.cycle_end_at IS NULL OR p.cycle_end_at>?3)
      AND (t.id=?4 OR (t.enabled=1 AND t.plan_id IS ?5 AND t.protocol_id=?6 AND t.speed_option_id=?7 AND t.ip_option_id=?8
        AND t.slot_device_limit>=?9))
    ORDER BY p.id`)
    .bind(expiresAt === null ? null : new Date(expiresAt).toISOString(), template.provider_account_id, now, template.id,
      template.plan_id, template.protocol_id, template.speed_option_id, template.ip_option_id, template.slot_device_limit)
    .all<Pool & { pool_regions: string; template_updated: string; slots_used: number; reserved_bytes: number; expiry_distance: number }>()
  const requestedRegions = regions(template)
  const candidates = results.flatMap(pool => {
    const poolRegions = new Set(JSON.parse(pool.pool_regions) as string[])
    const common = requestedRegions.filter(region => poolRegions.has(region) && (!exact || exact === region))
    if (!common.length || pool.slots_used >= pool.slot_capacity) return []
    return [{ pool, region: nearestRegion(common, requested), slotsUsed: pool.slots_used, reservedBytes: pool.reserved_bytes,
      expiryDistanceDays: pool.expiry_distance }]
  })
  const ranked = rankCandidates(candidates.filter(c => c.reservedBytes + template.slot_traffic_bytes <= quotaLimit(c.pool.allowance_bytes)), requested)
  if (!ranked.length && candidates.length) throw quotaExceeded()
  return ranked[0]
}

export function allocate({ db, actor, requestKey }: WriteContext, input: AllocateInput) {
  const slotId = crypto.randomUUID()
  const jobId = crypto.randomUUID()
  const instanceId = input.userPlanInstanceId ?? null
  const key = JSON.stringify(['provision_slot', input.userId, requestKey ?? slotId])
  const request = JSON.stringify([input.templateId, input.userId, instanceId, input.region ?? null])

  return withWriteRetry(async () => {
    const previous = await findJob(db, key, request)
    if (previous) return { slot: slotView((await readSlot(db, previous.slot_id!))!), jobId: previous.id }
    if (instanceId) {
      const existing = await db.prepare(`SELECT s.id, j.id AS jobId, j.payload
        FROM provider_slots s JOIN provider_jobs j ON j.slot_id=s.id AND j.kind='provision_slot'
        WHERE s.user_plan_instance_id=? AND s.${live}`).bind(instanceId)
        .first<{ id: string; jobId: string; payload: string }>()
      if (existing) {
        if (JSON.parse(existing.payload).request !== request) throw conflict()
        return { slot: slotView((await readSlot(db, existing.id))!), jobId: existing.jobId }
      }
    }

    const time = Date.now()
    const template = await readTemplate(db, input.templateId)
    if (!template) throw missing('template')
    if (!template.enabled) throw conflict()
    if (!planUserEnabled(await readPlanUser(db, input.userId))) throw missing('user')

    const instanceArgs = [instanceId, input.userId, template.plan_id, template.plan_id, time] as const
    const instance = instanceId ? await db.prepare(`SELECT expires_at FROM user_plans WHERE ${eligibleInstance}`)
      .bind(...instanceArgs).first<{ expires_at: number | null }>() : null
    if (instanceId && !instance) throw missing('user plan instance')
    const expiry = instance?.expires_at ?? null

    const { statements } = await prepareSlot({ db, actor }, { ...input, template, expiry, time, key, request, slotId, jobId })
    await commit(db, statements, conflict)
    return { slot: slotView((await readSlot(db, slotId))!), jobId }
  })
}


export async function prepareSlot({ db, actor }: WriteContext, input: AllocateInput & {
  template: Template; expiry: number | null; time: number; key: string; request: string;
  slotId: string; jobId: string; exactRegion?: string; beforeCreate?: () => void
}) {
  const { template, expiry, time, key, request, slotId, jobId } = input
  const instanceId = input.userPlanInstanceId ?? null
  const now = new Date(time).toISOString()
  // An account-wide count guards the no-pool decision against concurrent creation.
  const count = await db.prepare('SELECT count(*) FROM provider_pools WHERE provider_account_id=?')
    .bind(template.provider_account_id).first<number>('count(*)')
  const selected = await pickPool(db, template, input.region, expiry, now, input.exactRegion)
  const poolId = selected?.pool.id ?? crypto.randomUUID()
  const region = selected?.region ?? input.exactRegion ?? nearestRegion(regions(template), input.region)
  const statements = [
    guardTemplate(db, template),
    requireInBatch(db, availableUser, input.userId),
  ]
  if (instanceId) {
    statements.push(requireInBatch(db, `EXISTS (SELECT 1 FROM user_plans WHERE ${eligibleInstance} AND expires_at IS ?)`,
      instanceId, input.userId, template.plan_id, template.plan_id, time, expiry))
  }
  if (!selected) {
    input.beforeCreate?.()
    statements.push(requireInBatch(db, '(SELECT count(*) FROM provider_pools WHERE provider_account_id=?)=?', template.provider_account_id, count))
    const created = poolInsert(db, template, poolId, JSON.stringify(['create_pool', poolId]), request, now)
    statements.push(...created.statements,
      auditStatement(db, actor, 'post.providers.pools', 'provider_pool', poolId, { templateId: template.id, jobId: created.jobId }, now))
  }
  statements.push(
    requireInBatch(db, `EXISTS (SELECT 1 FROM provider_pools p WHERE p.id=? AND p.${availablePool}
      AND (SELECT count(*) FROM provider_slots WHERE pool_id=p.id AND ${reserved}) < p.slot_capacity
      AND (SELECT COALESCE(sum(traffic_quota_bytes), 0) FROM provider_slots WHERE pool_id=p.id AND ${reserved})
        <= p.allowance_bytes - (p.allowance_bytes / 20 + (p.allowance_bytes % 20 <> 0)) - ?
      AND EXISTS (SELECT 1 FROM provider_templates t, json_each(t.candidate_regions) r
        WHERE t.id=p.template_id AND r.value=? AND t.updated_at=?))`,
    poolId, now, template.slot_traffic_bytes, region, selected?.pool.template_updated ?? template.updated_at),
    db.prepare(`INSERT INTO provider_slots (id, pool_id, template_id, user_id, user_plan_instance_id, region, status,
      traffic_quota_bytes, device_limit, expires_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`)
      .bind(slotId, poolId, template.id, input.userId, instanceId, region, template.slot_traffic_bytes, template.slot_device_limit,
        expiry === null ? null : new Date(expiry).toISOString(), now, now),
    insertJob(db, { id: jobId, kind: 'provision_slot', slotId, poolId, key, now, payload: {
      request, region, protocolId: template.protocol_id, speedOptionId: template.speed_option_id, ipOptionId: template.ip_option_id,
      userPlanInstanceId: instanceId,
    } }),
    auditStatement(db, actor, 'post.providers.slots.allocate', 'provider_slot', slotId, { poolId, jobId }, now),
  )
  return { statements, region }
}
