import { readSubscriptionProviderUsage, type SubscriptionProviderUsage } from '../providers/usage.js'
import { readTrafficLedgers, type TrafficLedger } from './traffic-grants.js'
import { activationView, type ActivationFields } from './activation-state.js'
import type { DataEnv } from '../db/module-switch.js'
import { subscriptionNotFound } from '../delivery/user-access.js'
import { readSiteName, subscriptionDisplayName } from '../delivery/subscription-naming.js'
import { DomainService } from '../domains/domain-service.js'
import { EntitlementNotFound, EntitlementResolver, readPlanUser, type PlanUser } from './entitlements.js'
import { readPlanSummary, type MyPlanStatus, type PlanBucket } from './me.js'
import { changeToken } from './service.js'

// Keep selecting the existing token-reset write path by instance ownership.
export async function ownsPlanInstances(db: D1Database, userId: string) {
  try {
    const row = await db.prepare('SELECT 1 AS present FROM user_plans WHERE user_id=? LIMIT 1')
      .bind(userId).first<{ present: number }>()
    return row !== null && row.present !== undefined
  } catch (error) {
    if (error instanceof Error && /no such table/i.test(error.message)) return false
    throw error
  }
}

export type PlanSubscriptionPackage = ReturnType<typeof activationView> & {
  instanceId: string
  planId: string
  name: string
  status: MyPlanStatus
  bucket: PlanBucket
  startsAt: number
  expiresAt: number | null
  permanent: boolean
  nodeCount: number
  providerUsage?: SubscriptionProviderUsage
} & Partial<TrafficLedger>

export type PlanSubscriptionSummary = {
  status: 'active' | 'expired' | 'pending' | 'disabled' | 'none'
  name: string
  expiresAt: string | null
  lastExpiredAt: string | null
  nextExpiryAt: string | null
  expiringSoonCount: number
  permanent: boolean
  subscriptionUrl: string | null
  nodeCount: number
  hasAvailableNodes: boolean
  packages: PlanSubscriptionPackage[]
}

const iso = (value: number | null) => value === null ? null : new Date(value).toISOString()

async function aggregateNodes(db: D1Database, user: PlanUser, now: number) {
  try {
    return await new EntitlementResolver(db).resolve(user, null, now)
  } catch (error) {
    if (error instanceof EntitlementNotFound) throw subscriptionNotFound()
    throw error
  }
}

const packageStatus = `CASE
  WHEN p.id IS NOT NULL AND p.enabled=0 THEN 'plan_disabled'
  WHEN i.expires_at IS NOT NULL AND i.expires_at<=? OR (a.activated_at IS NULL AND a.deadline_at<=?) THEN 'expired'
  WHEN i.status='paused' THEN 'paused'
  WHEN i.starts_at>? OR (a.deadline_at IS NOT NULL AND a.activated_at IS NULL) THEN 'pending'
  ELSE 'active' END`

const bucketOf = (status: MyPlanStatus): PlanBucket =>
  status === 'paused' || status === 'plan_disabled' ? 'disabled' : status

// Keep the unified summary response shape and reuse the aggregate credential
// across subsequent views and redemptions.
export async function readPlanSubscriptionSummary(env: DataEnv, userId: string, now = Date.now()): Promise<PlanSubscriptionSummary> {
  const { DB: db } = env
  const user = await readPlanUser(db, userId)
  if (user === null || user.enabled !== 1 || user.deleted_at !== null) throw subscriptionNotFound()
  const [summary, nodes, rows, origin, siteName] = await Promise.all([
    readPlanSummary(db, userId, now),
    aggregateNodes(db, user, now),
    db.prepare(`SELECT i.id, i.plan_id, i.starts_at, i.expires_at, p.name AS plan_name, a.deadline_at, a.activated_at,
      ${packageStatus} AS display_status
      FROM user_plans i JOIN plan_definitions p ON p.id=i.plan_id
      LEFT JOIN p5_instance_activations a ON a.instance_id=i.id
      WHERE i.user_id=? AND i.status<>'revoked' AND (p.owner_user_id IS NULL OR p.owner_user_id=i.user_id)
      ORDER BY i.id`).bind(now, now, now, userId)
      .all<ActivationFields & { id: string; plan_id: string; starts_at: number; expires_at: number | null; plan_name: string;
        display_status: MyPlanStatus }>(),
    new DomainService(db).getOrigin('subscription'),
    readSiteName(db),
  ])
  let subscriptionUrl: string | null = null
  const onlyActivationGated = rows.results.length > 0 && rows.results.every(row => row.deadline_at != null && row.activated_at == null)
  if (origin !== null && !onlyActivationGated && (summary.total > 0 || await ownsPlanInstances(db, userId))) {
    // Token reset uses the plan path once the account has an instance.
    // Migrated credentials without ciphertext require a reset before copying.
    try {
      const { raw } = await changeToken(env, userId, null, userId, 'copy')
      subscriptionUrl = `${origin}/s/${raw}`
    } catch {
      subscriptionUrl = null
    }
  }
  const [ledgers, providerUsage] = await Promise.all([
    readTrafficLedgers(db, userId, rows.results.map(row => ({ id: row.id, effective: row.display_status === 'active' }))),
    readSubscriptionProviderUsage(db, userId, rows.results.map(row => row.id)),
  ])
  const packages = rows.results.map(row => ({
    ...activationView(row, now),
    ...ledgers.get(row.id),
    instanceId: row.id,
    planId: row.plan_id,
    name: subscriptionDisplayName(row.plan_name, user.username),
    status: row.display_status,
    bucket: bucketOf(row.display_status),
    startsAt: row.starts_at,
    expiresAt: row.expires_at,
    permanent: row.expires_at === null,
    nodeCount: nodes.nodeCounts.get(row.id) ?? 0,
    providerUsage: providerUsage.get(row.id),
  }))
  return {
    status: summary.accessStatus,
    // 聚合订阅展示名 = 品牌名.用户名。
    name: subscriptionDisplayName(siteName, user.username),
    expiresAt: iso(summary.validUntil),
    lastExpiredAt: iso(summary.lastExpiredAt),
    nextExpiryAt: iso(summary.nextExpiryAt),
    expiringSoonCount: summary.expiringSoonCount,
    permanent: summary.hasPermanentActivePlan,
    subscriptionUrl,
    nodeCount: nodes.nodes.length,
    hasAvailableNodes: nodes.nodes.length > 0,
    packages,
  }
}
