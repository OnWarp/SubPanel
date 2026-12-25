import { z } from 'zod'
import { getSetting, decodeSettingJson } from '../db/settings-repository.js'
import { DELIVERY_SETTING_KEYS, type DataEnv } from '../db/module-switch.js'
import { apiError } from '../platform/api-error.js'
import { getAdminSubscriptionPlanSummary } from '../plans/admin-summary.js'
import { planDefinitions, type PlanDefinitionRow } from '../plans/repository.js'
import { commit, durationEnd, prepareInstanceGrant, requireInBatch } from '../plans/service.js'
import { mutatePlanBinding } from './bindings.js'
import { subscriptionWindowStatus } from './expiry.js'
import type { Subscription } from './schema.js'

export const planSchema = z.object({
  name: z.string().trim().min(1).max(128),
  description: z.string().trim().max(2000).default(''),
  nodeIds: z.array(z.string().regex(/^node_[1-9]\d*$/)).max(500).transform((ids) => [...new Set(ids)]),
  durationDays: z.number().int().min(1).max(36500),
  trafficGb: z.number().finite().min(0).max(1e9).default(0),
  speedLimitMbps: z.number().int().min(0).max(1000000).default(0),
  deviceLimit: z.number().int().min(0).max(1000000).default(0),
  enabled: z.boolean().default(true),
  sortOrder: z.number().int().min(-1000000).max(1000000).default(0),
})
export type PlanInput = z.input<typeof planSchema>
export type Plan = z.output<typeof planSchema> & { id: string; createdAt: string; updatedAt: string }
export type PlanAssignment = { id: string; userId: string; planId: string; startsAt: string; expiresAt: string | null; status: 'active' | 'revoked'; source: 'admin' | 'trial'; note: string; createdAt: string; updatedAt: string; plan: Plan }
export type SubscriptionPlanSummary = { state: 'active' | 'none' | 'expired' | 'revoked' | 'pending' | 'disabled'; current: PlanAssignment | null; latest: PlanAssignment | null }

export function planMetadata(remark: string | null): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(remark ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

export async function findDefinition(db: D1Database, id: string) {
  return await planDefinitions.get(db, id) ?? db.prepare(
    'SELECT * FROM plan_definitions WHERE source_id=? ORDER BY source_type LIMIT 1',
  ).bind(id).first<PlanDefinitionRow>()
}

export async function listPlans(db: D1Database, id?: string): Promise<Plan[]> {
  const row = id === undefined ? null : await findDefinition(db, id)
  const rows = id === undefined
    ? (await db.prepare(`SELECT * FROM plan_definitions
      WHERE source_type='legacy_plan' AND owner_user_id IS NULL AND archived_at IS NULL`).all<PlanDefinitionRow>()).results
    : row && row.archived_at === null ? [row] : []
  if (!rows.length) return []
  const members = (await db.prepare(`SELECT plan_id,node_id FROM plan_node_members
    WHERE relation='included' AND (? IS NULL OR plan_id=?) ORDER BY position, node_id`)
    .bind(row?.id ?? null, row?.id ?? null).all<{ plan_id: string; node_id: string }>()).results
  const byPlan = new Map<string, string[]>()
  for (const member of members) {
    const ids = byPlan.get(member.plan_id) ?? []
    ids.push(member.node_id)
    byPlan.set(member.plan_id, ids)
  }
  return rows.map(definition => {
    const metadata = planMetadata(definition.remark)
    const nodeIds = byPlan.get(definition.id) ?? []
    return {
      id: definition.source_type === 'legacy_plan' ? definition.source_id! : definition.id,
      name: definition.name, description: definition.description,
      durationDays: Math.ceil((definition.duration_seconds ?? 0) / 86400),
      trafficGb: Number(metadata.old_traffic_gb ?? Number(metadata.old_quota_bytes ?? 0) / 1024 ** 3),
      speedLimitMbps: Number(metadata.old_speed_limit_mbps ?? 0),
      deviceLimit: Number(metadata.old_device_limit ?? 0), sortOrder: Number(metadata.old_sort_order ?? 0),
      enabled: definition.enabled === 1, createdAt: definition.created_at, updatedAt: definition.updated_at, nodeIds,
    }
  }).sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
}

export async function getPlan(db: D1Database, id: string): Promise<Plan> {
  const plan = (await listPlans(db, id))[0]
  if (!plan) throw apiError(404, 'PLAN_NOT_FOUND', '计划不存在')
  return plan
}

export async function savePlan(db: D1Database, input: PlanInput, id?: string): Promise<Plan> {
  const plan = planSchema.parse(input)
  const previous = id ? await findDefinition(db, id) : null
  if (id && (!previous || previous.archived_at)) throw apiError(404, 'PLAN_NOT_FOUND', '计划不存在')
  const nodes = JSON.stringify(plan.nodeIds)
  const now = new Date().toISOString()
  const planId = previous?.id ?? `plan_${crypto.randomUUID()}`
  const remark = JSON.stringify({
    ...planMetadata(previous?.remark ?? null), old_traffic_gb: plan.trafficGb,
    old_speed_limit_mbps: plan.speedLimitMbps, old_device_limit: plan.deviceLimit,
    old_sort_order: plan.sortOrder,
  })
  const fields = [plan.name, plan.description, remark, plan.durationDays * 86400, Number(plan.enabled), now] as const
  const nodeCount = await db.prepare('SELECT count(*) AS total FROM nodes WHERE id IN (SELECT value FROM json_each(?))')
    .bind(nodes).first<number>('total')
  if (nodeCount !== plan.nodeIds.length) throw apiError(404, 'NODE_NOT_FOUND', '节点不存在')
  await commit(db, [
    requireInBatch(db, '(SELECT count(*) FROM nodes WHERE id IN (SELECT value FROM json_each(?)))=?',
      nodes, plan.nodeIds.length),
    previous ? requireInBatch(db, 'EXISTS (SELECT 1 FROM plan_definitions WHERE id=? AND version=?)', planId, previous.version)
      : planDefinitions.prepareCreate(db, { id: planId, name: plan.name, description: plan.description, remark,
        duration_seconds: fields[3], enabled: plan.enabled ? 1 : 0, owner_user_id: null, archived_at: null,
        source_type: 'legacy_plan', source_id: planId, version: 1, outbound_rename: null, created_at: now, updated_at: now }),
    ...(previous ? [db.prepare(`UPDATE plan_definitions SET name=?,description=?,remark=?,duration_seconds=?,
      enabled=?,updated_at=?,version=version+1 WHERE id=?`).bind(...fields, planId),
    db.prepare(`DELETE FROM plan_node_members WHERE plan_id=? AND relation='included'
      AND node_id NOT IN (SELECT value FROM json_each(?))`).bind(planId, nodes)] : []),
    db.prepare(`INSERT INTO plan_node_members
      (plan_id, node_id, relation, position, origin, created_at, updated_at)
      SELECT ?, selected.value, 'included', selected.key, 'manual', ?, ?
      FROM json_each(?) AS selected WHERE 1
      ON CONFLICT(plan_id, node_id) DO UPDATE SET relation='included', origin='manual',
        position=excluded.position, updated_at=excluded.updated_at`).bind(planId, now, now, nodes),
    bumpDeliveryRevision(db, now),
  ])
  return getPlan(db, planId)
}

export async function deletePlan(db: D1Database, id: string): Promise<void> {
  const plan = await getPlan(db, id)
  const trial = await readTrialSettings(db)
  const definition = await findDefinition(db, id)
  if (trial.trialPlanId === id || trial.trialPlanId === plan.id || trial.trialPlanId === definition?.id) {
    throw apiError(409, 'PLAN_IN_USE', '计划正在用于注册试用')
  }
  try {
    await db.prepare('DELETE FROM plan_definitions WHERE id=?').bind(definition?.id ?? id).run()
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('FOREIGN KEY constraint failed')) throw error
    throw apiError(409, 'PLAN_IN_USE', '计划已有订阅记录，请停用')
  }
}

export function subscriptionPlanState(subscription: Pick<Subscription, 'planRevoked' | 'expiresAt' | 'startsAt' | 'createdAt' | 'enabled'>, plan: Plan | null, now: number): SubscriptionPlanSummary['state'] {
  if (!plan) return 'none'
  if (subscription.planRevoked) return 'revoked'
  const window = subscriptionWindowStatus(subscription, now)
  if (window) return window
  return subscription.enabled && plan.enabled ? 'active' : 'disabled'
}

export function getSubscriptionPlanSummary(db: D1Database, userId: string, now = new Date().toISOString()) {
  return getAdminSubscriptionPlanSummary(db, userId, Date.parse(now))
}

export function bumpDeliveryRevision(db: D1Database, now: string, guarded = false) {
  return db.prepare(`INSERT INTO system_settings (key, value, updated_at)
    SELECT ?, '1', ? ${guarded ? 'WHERE changes() = 1' : ''}
    ON CONFLICT(key) DO UPDATE SET value = cast(value AS INTEGER) + 1, updated_at = excluded.updated_at`)
    .bind(DELIVERY_SETTING_KEYS.revision, now)
}

export async function requirePlanStorage(_env: DataEnv) {
  // The plan model is available independently of the retired delivery store.
}

export async function operateSubscriptionPlan(
  env: DataEnv, userId: string, action: 'grant' | 'renew' | 'switch' | 'revoke', planId?: string,
  note = '', now = new Date().toISOString(), actor = 'admin', requestId?: string, expectedRevision?: number,
) {
  if (requestId === undefined || expectedRevision === undefined) {
    throw apiError(422, 'BINDING_REVISION_REQUIRED', '请提供授权版本与请求编号')
  }
  const binding = await mutatePlanBinding(env, userId, { action, planId, note, requestId, expectedRevision }, actor, Date.parse(now))
  return { ...(await getSubscriptionPlanSummary(env.DB, userId, now)), subscriptionId: null, binding }
}
export const trialSchema = z.object({ trialPlanId: z.string().min(1).nullable(), trialDays: z.number().int().min(1).max(36500).nullable() })
export async function readTrialSettings(db: D1Database): Promise<z.infer<typeof trialSchema>> {
  const [plan, days] = await Promise.all([getSetting(db,'trial_plan_id'),getSetting(db,'trial_days')])
  return trialSchema.parse({ trialPlanId: plan === null ? null : decodeSettingJson(plan), trialDays: days === null ? null : decodeSettingJson(days) })
}
export async function trialSubscriptionStatements(env: DataEnv, userId: string, now: string): Promise<D1PreparedStatement[]> {
  const settings = await readTrialSettings(env.DB)
  if (!settings.trialPlanId || !settings.trialDays) return []
  const { DB: db } = env
  const plan = await getPlan(db, settings.trialPlanId)
  if (!plan.enabled) return []
  const definition = await findDefinition(db, settings.trialPlanId)
  if (!definition || definition.owner_user_id !== null) return []
  const startsAt = Date.parse(now)
  const grant = await prepareInstanceGrant(env, {
    userId, planId: definition.id, startsAt, expiresAt: durationEnd(startsAt, settings.trialDays * 86400),
    source: 'trial', sourceId: null, remark: null, actor: userId, action: 'subscription.trial',
    detail: { userId, planId: definition.id }, stamp: now,
  })
  return [
    requireInBatch(db, `changes()=1 AND EXISTS (SELECT 1 FROM plan_definitions WHERE id=? AND version=? AND
      enabled=1 AND archived_at IS NULL AND owner_user_id IS NULL)`, definition.id, definition.version),
    ...grant.statements,
  ]
}
