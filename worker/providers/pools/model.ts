import { apiError } from '../../platform/api-error.js'

export type BillingMode = 'plan' | 'payg'
export type PoolStatus = 'provisioning' | 'active' | 'paused' | 'exhausted' | 'closed' | 'failed'
export const slotStatuses = ['pending', 'provisioning', 'active', 'paused', 'expired', 'released', 'failed'] as const
export type SlotStatus = typeof slotStatuses[number]

export type Template = {
  id: string
  plan_id: string | null
  provider_account_id: string
  name: string
  billing_mode: BillingMode
  slots_per_pool: number
  slot_traffic_bytes: number
  slot_device_limit: number
  candidate_regions: string
  protocol_id: string
  speed_option_id: string
  ip_option_id: string
  pool_budget_cents: number
  enabled: number
  updated_at: string
}

export type Pool = {
  id: string
  provider_account_id: string
  template_id: string
  billing_mode: BillingMode
  workspace_number: string | null
  status: PoolStatus
  slot_capacity: number
  allowance_bytes: number
  used_bytes: number
  monthly_cost_cents: number
  renew_status: 'auto' | 'manual' | 'cancelled'
  cycle_end_at: string | null
}

export type Slot = {
  id: string
  pool_id: string
  template_id: string
  user_id: string
  user_label: string
  user_plan_instance_id: string | null
  region: string
  network_number: string | null
  status: SlotStatus
  traffic_quota_bytes: number
  used_bytes: number
  device_limit: number
  cost_cents: number
  expires_at: string | null
  last_synced_at: string | null
}

// Expired slots can still have an upstream network reserving its quota.
export function reservedSlots(prefix = '') {
  return `(${prefix}status IN ('pending','provisioning','active','paused')
    OR (${prefix}status IN ('expired','failed') AND ${prefix}network_number IS NOT NULL))`
}

export const reserved = reservedSlots()
export const live = "status IN ('pending', 'provisioning', 'active', 'paused')"
const poolSelect = `SELECT p.*, (SELECT count(*) FROM provider_slots WHERE pool_id=p.id AND ${reserved}) AS slots_used FROM provider_pools p`
const slotSelect = 'SELECT s.*, COALESCE(u.username, s.user_id) AS user_label FROM provider_slots s LEFT JOIN users u ON u.id=s.user_id'

export const missing = (entity: string) => apiError(404, 'PROVIDER_NOT_FOUND', `供应资源不存在：${entity}`)
export const conflict = () => apiError(409, 'PROVIDER_CONFLICT', '供应资源状态已变更或当前不可操作')
export const quotaExceeded = () => apiError(409, 'PROVIDER_POOL_QUOTA_EXCEEDED', '槽位子额度之和不能超过资源池额度的 95%')

export function readTemplate(db: D1Database, id: string) {
  return db.prepare('SELECT * FROM provider_templates WHERE id=?').bind(id).first<Template>()
}

export function readPool(db: D1Database, id: string) {
  return db.prepare(`${poolSelect} WHERE p.id=?`).bind(id).first<Pool & { slots_used: number }>()
}

export function readSlot(db: D1Database, id: string) {
  return db.prepare(`${slotSelect} WHERE s.id=?`).bind(id).first<Slot>()
}

export async function listPools(db: D1Database, accountId: string) {
  const { results } = await db.prepare(`${poolSelect} WHERE p.provider_account_id=? ORDER BY p.created_at, p.id`).bind(accountId)
    .all<Pool & { slots_used: number }>()
  return results.map(poolView)
}

export async function listSlots(db: D1Database, poolId: string | null, status: SlotStatus | null) {
  const { results } = await db.prepare(`${slotSelect} WHERE (?1 IS NULL OR s.pool_id=?1) AND (?2 IS NULL OR s.status=?2)
    ORDER BY s.created_at, s.id`).bind(poolId, status).all<Slot>()
  return results.map(slotView)
}

export function regions(template: Template): string[] {
  return JSON.parse(template.candidate_regions) as string[]
}

export function templateView(t: Template & { traffic_plan_number: string | null }) {
  return {
    id: t.id, planId: t.plan_id, accountId: t.provider_account_id, name: t.name,
    billingMode: t.billing_mode, slotsPerPool: t.slots_per_pool, slotTrafficBytes: t.slot_traffic_bytes,
    slotDeviceLimit: t.slot_device_limit, candidateRegions: regions(t), estimatedMonthlyCostCents: t.pool_budget_cents,
    enabled: t.enabled === 1, trafficPlanNumber: t.traffic_plan_number,
    protocolId: t.protocol_id, speedOptionId: t.speed_option_id, ipOptionId: t.ip_option_id,
  }
}

export function poolView(p: Pool & { slots_used: number }) {
  return {
    id: p.id, accountId: p.provider_account_id, templateId: p.template_id, billingMode: p.billing_mode,
    workspaceNumber: p.workspace_number, status: p.status, slotCapacity: p.slot_capacity, slotsUsed: p.slots_used,
    fillRate: p.slots_used / p.slot_capacity, allowanceBytes: p.allowance_bytes, usedBytes: p.used_bytes,
    monthlyCostCents: p.monthly_cost_cents, renewStatus: p.renew_status, cycleEndAt: p.cycle_end_at,
  }
}

export function slotView(s: Slot) {
  return {
    id: s.id, poolId: s.pool_id, templateId: s.template_id, userId: s.user_id, userLabel: s.user_label,
    userPlanInstanceId: s.user_plan_instance_id, region: s.region, networkNumber: s.network_number,
    status: s.status, trafficQuotaBytes: s.traffic_quota_bytes, usedBytes: s.used_bytes, deviceLimit: s.device_limit,
    costCents: s.cost_cents, expiresAt: s.expires_at, lastSyncedAt: s.last_synced_at,
  }
}
