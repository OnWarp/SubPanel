import type { ActivationState } from './my-plan-model'

export const DAY_SECONDS = 86400
export const DURATION_PRESETS = [7, 30, 90, 365] as const

export type PlanStatus = 'enabled' | 'disabled' | 'archived'
export type InstanceStatus = 'pending' | 'active' | 'paused' | 'expired' | 'revoked' | 'plan_disabled'
export type PlanSource = 'admin' | 'redeem' | 'manual' | 'migration' | 'trial'
export type RedeemStatus = 'active' | 'disabled' | 'expired' | 'exhausted'

export type PlanGroup = {
  id: string
  name: string
  enabled: boolean
  nodeCount: number
  empty: boolean
}

export type PlanStats = {
  userCount: number
  instanceCount: number
  total: number
  active: number
  paused: number
  revoked: number
  expired: number
  pending: number
}

export type PlanDefinition = {
  id: string
  name: string
  description: string
  remark: string | null
  note: string
  duration_seconds: number | null
  enabled: 0 | 1
  archived_at: string | null
  version: number
  status: PlanStatus
  nodeGroupIds: string[]
  nodeGroups: PlanGroup[]
  nodeCount: number
  userCount: number
  instanceCount: number
  stats: PlanStats
  created_at: string
  updated_at: string
}

export function planDisplayNote({ note, remark }: Pick<PlanDefinition, 'note' | 'remark'>) {
  if (!remark || note !== remark || !remark.trimStart().startsWith('{')) return note
  try {
    const value: unknown = JSON.parse(remark)
    if (value && typeof value === 'object'
      && (('note' in value && value.note === null) || 'old_traffic_gb' in value || 'template_version_id' in value)) {
      return ''
    }
  } catch {
    // Older plans can still contain a plain-text remark.
  }
  return note
}

export type PlanInstance = ActivationState & {
  activation_redemption_id?: string | null
  id: string
  user_id: string
  plan_id: string
  name: string
  starts_at: number
  expires_at: number | null
  status: 'active' | 'paused' | 'revoked'
  source: PlanSource
  source_id: string | null
  remark: string | null
  version: number
  plan_enabled: number
  nodeCount: number
  copyable: boolean
  username?: string
}

export type AggregateSubscription = {
  subscriptionUrl: string | null
  issued: boolean
  copyable: boolean
  nodeCount: number
}

export type RedeemPurpose = 'create' | 'renew' | 'traffic'

export type RedeemCode = {
  trafficBytes?: number | null
  activationWindowSeconds?: number | null
  purpose: RedeemPurpose
  renewMonths: number | null
  reconciliationPending: boolean
  batchDisabled: boolean
  batchId: string | null
  id: string
  masked: string
  tail: string
  planId: string
  planName: string | null
  durationMode: 'plan_default' | 'fixed' | 'permanent'
  durationSeconds: number | null
  validFrom: number | null
  validUntil: number | null
  maxUses: number
  usedCount: number
  perUserLimit: number
  enabled: boolean
  remark: string | null
}

export type CodeRedemption = {
  grantId?: string | null
  addedBytes?: number | null
  revokedAt?: number | null
  purpose: RedeemPurpose
  beforeExpiry: number | null
  afterExpiry: number | null
  id: string
  codeId: string
  userId: string
  userPlanId: string | null
  redeemedAt: string
  requestId: string
  username: string | null
  instanceStatus: string | null
  expiresAt: number | null
  planName: string | null
}

const planStatusLabels: Record<PlanStatus, string> = { enabled: '启用', disabled: '停用', archived: '已归档' }
const instanceStatusLabels: Record<InstanceStatus, string> = {
  pending: '未生效', active: '有效', paused: '已暂停', expired: '已过期', revoked: '已撤销', plan_disabled: '套餐停用',
}
const sourceLabels: Record<PlanSource, string> = {
  admin: '管理员', redeem: '兑换', manual: '手动', migration: '迁移', trial: '试用',
}
const redeemStatusLabels: Record<RedeemStatus, string> = {
  active: '有效', disabled: '停用', expired: '已过期', exhausted: '已用完',
}

export function planDeletion({ status, userCount, instanceCount, stats }: Pick<PlanDefinition, 'status' | 'userCount' | 'instanceCount' | 'stats'>) {
  if (status !== 'archived') return null
  if (userCount > 0 || instanceCount > 0) {
    return { blocked: `该套餐下还有 ${userCount} 位用户（${instanceCount} 个未撤销实例），无法删除，需先撤销全部实例` }
  }
  if (stats.total > 0) return { blocked: `该套餐仍有 ${stats.total} 个历史实例，无法删除` }
  return { blocked: null }
}

export { errorMessage as errorText } from '../../app/api'

export function formatDuration(seconds: number | null) {
  if (seconds === null) return '永久'
  if (seconds % DAY_SECONDS === 0) return `${seconds / DAY_SECONDS} 天`
  return `${seconds} 秒`
}

export function formatInstant(value: number | null) {
  if (value === null) return '永久'
  return new Date(value).toLocaleString('zh-CN')
}

export function formatStamp(value: string | null) {
  if (!value) return '—'
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString('zh-CN')
}

export function planStatusLabel(status: PlanStatus) {
  return planStatusLabels[status]
}

export function instanceStatus(row: Pick<PlanInstance, 'status' | 'plan_enabled' | 'starts_at' | 'expires_at' | 'activationStatus'>, now = Date.now()): InstanceStatus {
  if (row.status === 'revoked') return 'revoked'
  if (!row.plan_enabled) return 'plan_disabled'
  if (row.activationStatus === 'activationExpired' || (row.expires_at !== null && row.expires_at <= now)) return 'expired'
  if (row.status === 'paused') return 'paused'
  if (row.starts_at > now || row.activationStatus === 'pending') return 'pending'
  return 'active'
}

export function instanceStatusLabel(status: InstanceStatus) {
  return instanceStatusLabels[status]
}

export function sourceLabel(source: string) {
  return sourceLabels[source as PlanSource] ?? source
}

export function redeemStatus(code: Pick<RedeemCode, 'enabled' | 'validUntil' | 'usedCount' | 'maxUses'>, now = Date.now()): RedeemStatus {
  if (!code.enabled) return 'disabled'
  if (code.validUntil !== null && code.validUntil <= now) return 'expired'
  if (code.usedCount >= code.maxUses) return 'exhausted'
  return 'active'
}

export function redeemStatusLabel(status: RedeemStatus) {
  return redeemStatusLabels[status]
}

export function redeemDuration(code: Pick<RedeemCode, 'durationMode' | 'durationSeconds'>) {
  if (code.durationMode === 'permanent') return '永久'
  if (code.durationMode === 'plan_default') return '跟随套餐'
  return formatDuration(code.durationSeconds)
}

export function groupSummary(plan: Pick<PlanDefinition, 'nodeGroups'>) {
  const names = plan.nodeGroups.map((group) => group.name)
  if (!names.length) return '—'
  if (names.length <= 2) return names.join('、')
  return `${names.slice(0, 2).join('、')} 等 ${names.length} 个`
}

export function pageCountFor(page: number, rows: number, limit: number) {
  return rows === limit ? page + 1 : page
}

// Request body for "生成兑换码". The duration select stays on screen for every
// non-renew purpose, so durationMode must always travel with the request: it
// used to be dropped whenever a reissue receipt was filled in, which silently
// discarded a "指定天数" choice and sent durationSeconds against the default
// mode — a combination the server rejects as invalid parameters even though
// the codes were meanwhile created for it.
export function redeemGenerateBody(input: {
  planId: string
  purpose: RedeemPurpose
  quantity: number
  maxUses: number
  remark: string | null
  durationMode: 'snapshot' | 'fixed' | 'permanent'
  durationSeconds?: number
  renewMonths?: number
  trafficBytes?: number
  activationWindowSeconds?: number
  originalRedemptionId?: string
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    planId: input.planId, purpose: input.purpose, quantity: input.quantity, maxUses: input.maxUses, remark: input.remark,
  }
  if (input.purpose === 'renew') body.renewMonths = input.renewMonths
  if (input.purpose === 'traffic') body.trafficBytes = input.trafficBytes
  if (input.purpose === 'create' && input.activationWindowSeconds) body.activationWindowSeconds = input.activationWindowSeconds
  if (input.purpose !== 'renew') {
    body.durationMode = input.durationMode
    // Seconds are only meaningful — and only accepted — for a fixed-length
    // create code. A traffic code keeps the instance expiry, so the day input
    // the form leaves mounted must not leak a durationSeconds field.
    if (input.purpose === 'create' && input.durationMode === 'fixed') body.durationSeconds = input.durationSeconds
    if (input.originalRedemptionId) body.originalRedemptionId = input.originalRedemptionId
  }
  return body
}
