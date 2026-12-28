import { allocateInstance, readPlanTemplates } from './distribution.js'
import { regions } from '../providers/pools/model.js'
import { z } from 'zod'
import { expiryFromDuration } from '../../shared/subscription-duration.js'
import { fromBase64Url, toBase64Url } from '../platform/crypto.js'
import { formatCode, normalizeCode } from '../../shared/redemption-code.js'
import { auditStatement } from '../admin/audit.js'
import type { DataEnv } from '../db/module-switch.js'
import { subscriptionNotFound } from '../delivery/user-access.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { instanceDisplayStatus, planUserEnabled, readPlanUser, type PlanInstance } from './entitlements.js'
import { codeDigest, generateCode, matchesCodeTag, readKeyring } from '../redemption/credentials.js'
import { limitPlanCodeGeneration, limitPlanRedeem, planRedeemLimits, recordPlanRedeemFailure } from './redeem-limits.js'
import { redeemCodes, type RedeemCodeRow, type RedemptionRow, type SubscriptionTokenRow, type UserPlanRow } from './repository.js'
import { expiryForSnapshot, readSnapshotDefinition, snapshotConfig, snapshotDefinitionSql } from './snapshots.js'
import { revealPlanToken } from './tokens.js'
import {
  checkWindow, commit, conflict, durationEnd, invalidDuration, notAssignable, planBatchAborted,
  prepareInstanceGrant, requireInBatch,
} from './service.js'

import { activationAllowed, activationView, type ActivationFields } from './activation-state.js'
import { openTrafficBytes, trafficQuota } from './traffic-grants.js'

type RedeemEnv = DataEnv & Pick<Env, 'REDEMPTION_HMAC_KEYS' | 'P5_REDEMPTION_FINGERPRINT_KEY' |
  'P5_ISSUANCE_ENABLED' | 'P5_REDEMPTION_WRITES_ENABLED'>
export const redeemPurposes = ['create', 'renew', 'traffic'] as const
type Purpose = typeof redeemPurposes[number]
type RenewalEffect = { targetInstanceId: string; beforeExpiry: number; afterExpiry: number }
type TrafficEffect = { targetInstanceId: string; grantId: string; addedBytes: number; quotaBytes: number }
type Effect = RenewalEffect | TrafficEffect
const unavailable = () => apiError(503, 'REDEMPTION_UNAVAILABLE', '兑换服务暂不可用')
const targetError = (code: string, message: string) => apiError(409, code, message)
const ineligible = () => targetError('TARGET_INELIGIBLE', '此套餐不符合兑换条件')
const targetRequired = () => apiError(400, 'TARGET_REQUIRED', '请选择要兑换的套餐')

async function fingerprintKey(env: RedeemEnv) {
  const raw = env.P5_REDEMPTION_FINGERPRINT_KEY ?? ''
  if (!/^[A-Za-z0-9_-]{43}$/u.test(raw)) throw unavailable()
  const bytes = fromBase64Url(raw)
  if (bytes.length !== 32 || toBase64Url(bytes) !== raw) throw unavailable()
  return crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

function fingerprintInput(code: string, purpose: Purpose, target: string | undefined, region?: string) {
  return new TextEncoder().encode(JSON.stringify(['plan-redeem/v1', code, purpose, target ?? null, ...(region ? [region] : [])]))
}

const remark = z.string().max(2000).nullable()
const instant = z.number().int()

export const generateRedeemInput = z.object({
  planId: z.string().min(1).max(512),
  purpose: z.enum(redeemPurposes).default('create'),
  trafficBytes: z.number().int().positive().optional(),
  originalRedemptionId: z.string().min(1).max(512).optional(),
  activationWindowSeconds: z.number().int().min(3600).max(2592000).optional(),
  renewMonths: z.number().int().min(1).max(36).optional(),
  quantity: z.number().int().min(1).max(planRedeemLimits.quantity).default(1),
  maxUses: z.number().int().min(1).max(1000).default(1),
  perUserLimit: z.number().int().min(1).max(1000).default(1),
  durationMode: z.enum(['snapshot', 'inherit', 'fixed', 'permanent']).default('snapshot'),
  durationSeconds: z.number().int().positive().optional(),
  validFrom: instant.nullable().optional(),
  validUntil: instant.nullable().optional(),
  remark: remark.optional(),
}).strict().superRefine((input, context) => {
  if ((input.purpose === 'renew') !== (input.renewMonths !== undefined)) {
    context.addIssue({ code: 'custom', path: ['renewMonths'], message: '仅续期用途需要自然月数' })
  }
  if ((input.purpose === 'traffic') !== (input.trafficBytes !== undefined)) {
    context.addIssue({ code: 'custom', path: ['trafficBytes'], message: '仅流量用途需要字节数' })
  }
  if (input.originalRedemptionId && input.purpose === 'renew') {
    context.addIssue({ code: 'custom', path: ['originalRedemptionId'], message: '续期码不支持关联补发' })
  }
  if (input.purpose !== 'create' && input.activationWindowSeconds !== undefined) {
    context.addIssue({ code: 'custom', path: ['activationWindowSeconds'], message: '仅新建用途支持激活期限' })
  }
  if (input.purpose !== 'create' && input.durationMode !== 'snapshot') {
    context.addIssue({ code: 'custom', path: ['durationMode'], message: '此用途使用实例原有有效期' })
  }
  if (input.durationMode === 'fixed' && input.durationSeconds === undefined) {
    context.addIssue({ code: 'custom', path: ['durationSeconds'], message: '固定时长需要秒数' })
  }
  if (input.durationMode !== 'fixed' && input.durationSeconds !== undefined) {
    context.addIssue({ code: 'custom', path: ['durationSeconds'], message: '仅固定时长接受秒数' })
  }
})

export const updateRedeemInput = z.object({
  enabled: z.boolean().optional(),
  remark: remark.optional(),
}).strict().refine(input => input.enabled !== undefined || input.remark !== undefined)

export type MaskedCode = {
  id: string
  masked: string
  tail: string
  planId: string
  durationMode: RedeemCodeRow['duration_mode']
  durationSeconds: number | null
  validFrom: number | null
  validUntil: number | null
  maxUses: number
  usedCount: number
  perUserLimit: number
  enabled: boolean
  remark: string | null
  batchId: string | null
  purpose: Purpose
  trafficBytes: number | null
  activationWindowSeconds: number | null
  renewMonths: number | null
  reconciliationPending: boolean
  batchDisabled: boolean
}

const codeInvalid = () => apiError(422, 'CODE_INVALID', '兑换码不可用')
const codeExhausted = () => apiError(409, 'CODE_EXHAUSTED', '兑换次数已用完')
const codeUserLimit = () => apiError(409, 'CODE_USER_LIMIT', '已达到个人兑换次数')
const idempotencyConflict = () => apiError(409, 'CONFLICT', '此请求已用于其他兑换')

type CodeMetadata = { purpose: Purpose | null; renew_months: number | null; traffic_bytes: number | null; activation_window_seconds: number | null; disabled_at: number | null }

export function maskRedeemCode(row: RedeemCodeRow & Partial<CodeMetadata>): MaskedCode {
  return {
    id: row.id, masked: `••••${row.tail}`, tail: row.tail, planId: row.plan_id,
    durationMode: row.duration_mode, durationSeconds: row.duration_seconds,
    validFrom: row.valid_from, validUntil: row.valid_until, maxUses: row.max_uses, usedCount: row.used_count,
    perUserLimit: row.per_user_limit, enabled: row.enabled === 1 && row.disabled_at == null, remark: row.remark, batchId: row.batch_id,
    trafficBytes: row.traffic_bytes ?? null, activationWindowSeconds: row.activation_window_seconds ?? null,
    purpose: row.purpose ?? 'create', renewMonths: row.renew_months ?? null, reconciliationPending: !row.p5_snapshot_id, batchDisabled: row.disabled_at != null,
  }
}

function codeWindow(from: number | null, until: number | null, now: number) {
  checkWindow(now, null)
  if (from !== null) checkWindow(0, from + 1)
  if (until !== null && from !== null && until <= from) throw invalidDuration()
  if (until !== null && until <= now) throw invalidDuration()
}

function grantExpiry(code: RedeemCodeRow, planSeconds: number | null, now: number) {
  if (code.duration_mode === 'permanent') return null
  if (code.duration_mode === 'fixed') {
    if (code.duration_seconds === null) throw invalidDuration()
    return durationEnd(now, code.duration_seconds)
  }
  return planSeconds === null ? null : durationEnd(now, planSeconds)
}

function snapshotDuration(planSeconds: number | null, input: z.infer<typeof generateRedeemInput>) {
  if (input.durationMode === 'permanent') return { mode: 'permanent' as const, seconds: null }
  if (input.durationMode === 'fixed') return { mode: 'fixed' as const, seconds: input.durationSeconds! }
  return planSeconds === null
    ? { mode: 'permanent' as const, seconds: null }
    : { mode: 'fixed' as const, seconds: planSeconds }
}

export async function generateRedeemCodes(env: RedeemEnv, actor: string, input: z.infer<typeof generateRedeemInput>, now = Date.now(), requestId?: string,
  extra?: { auditDetail?: Record<string, unknown>; statements?: (issued: { batchId: string; codes: { id: string; code: string; tail: string }[] }) => D1PreparedStatement[] | Promise<D1PreparedStatement[]> }) {
  const { DB: db } = env
  if (env.P5_ISSUANCE_ENABLED === 'false') throw unavailable()
  await fingerprintKey(env)
  codeWindow(input.validFrom ?? null, input.validUntil ?? null, now)
  await limitPlanCodeGeneration(db, actor)
  const { row: plan, config } = await readSnapshotDefinition(db, input.planId)
  const duration = snapshotDuration(plan.duration_seconds, input)
  if (input.purpose === 'create' && input.durationMode === 'fixed') config.duration = { unit: 'second', value: input.durationSeconds! }
  if (input.purpose === 'create' && input.durationMode === 'permanent') config.duration = null
  expiryForSnapshot(now, config.duration)
  const snapshotId = crypto.randomUUID()
  const { active, keys } = await readKeyring(env.REDEMPTION_HMAC_KEYS)
  const key = keys.get(active)!
  const batchId = crypto.randomUUID()
  const seen = new Set<string>()
  const issued: { id: string; canonical: string; tail: string; digest: string }[] = []
  for (let offset = 0; offset < input.quantity; offset += 1) {
    let canonical = await generateCode(key)
    while (seen.has(canonical)) canonical = await generateCode(key)
    seen.add(canonical)
    issued.push({ id: crypto.randomUUID(), canonical, tail: canonical.slice(-4), digest: await codeDigest(key, canonical) })
  }
  const stamp = new Date(now).toISOString()
  const reissueGuard = `EXISTS (SELECT 1 FROM redemptions r JOIN redeem_codes c ON c.id=r.code_id
    LEFT JOIN p5_traffic_grants g ON g.redemption_id=r.id
    LEFT JOIN p5_instance_activations a ON a.redemption_id=r.id
    LEFT JOIN user_plans i ON i.id=a.instance_id
    WHERE r.id=? AND c.plan_id=? AND (('traffic'=? AND g.revoked_at IS NOT NULL)
      OR ('create'=? AND a.activated_at IS NULL AND (a.deadline_at<=? OR i.expires_at<=?))))`
  const reissueArgs = [input.originalRedemptionId ?? null, input.planId, input.purpose, input.purpose, now, now] as const
  if (input.originalRedemptionId &&
    !await db.prepare(`SELECT 1 AS eligible WHERE ${reissueGuard}`).bind(...reissueArgs).first()) {
    throw apiError(409, 'REISSUE_INELIGIBLE', '原收据不符合补发条件')
  }
  const statements = [
    ...(input.originalRedemptionId ? [requireInBatch(db, reissueGuard, ...reissueArgs)] : []),
    requireInBatch(db, `EXISTS (SELECT 1 FROM (${snapshotDefinitionSql}) current
      WHERE version=? AND remark IS ? AND duration_seconds IS ? AND members_json=?)`,
      plan.id, plan.version, plan.remark, plan.duration_seconds, plan.members_json),
    db.prepare(`INSERT INTO p5_plan_snapshots(id,plan_id,definition_version,template_version_id,config_json,created_at)
      VALUES (?,?,?,?,?,?)`).bind(snapshotId, plan.id, plan.version, config.templateVersionId, JSON.stringify(config), now),
    db.prepare(`INSERT INTO p5_redeem_batches(id,plan_snapshot_id,purpose,created_by,created_at,renew_months,traffic_bytes,activation_window_seconds)
      VALUES (?,?,?,?,?,?,?,?)`).bind(batchId, snapshotId, input.purpose, actor, now, input.renewMonths ?? null, input.trafficBytes ?? null, input.activationWindowSeconds ?? null),
    db.prepare(`INSERT INTO redeem_codes
      (id, code_digest, digest_key_version, tail, plan_id, duration_mode, duration_seconds, valid_from, valid_until,
       max_uses, used_count, per_user_limit, enabled, remark, batch_id, p5_snapshot_id, p5_batch_id)
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), ?, json_extract(value, '$[2]'),
        ?, ?, ?, ?, ?, ?, 0, ?, 1, ?, ?, ?, ?
      FROM json_each(?)`).bind(active, input.planId, duration.mode, duration.seconds, input.validFrom ?? null,
      input.validUntil ?? null, input.maxUses, input.perUserLimit, input.remark ?? null, batchId, snapshotId, batchId,
      JSON.stringify(issued.map(code => [code.id, code.digest, code.tail]))),
    db.prepare(`INSERT INTO system_settings(key, value, updated_at)
      SELECT 'plan_write_conflict', NULL, '' WHERE changes() <> ?`).bind(input.quantity),
    // F08: the callback may be async so sensitive payloads can be encrypted
    // (AES-GCM) before the statements are assembled.
    ...(await extra?.statements?.({ batchId, codes: issued.map(code => ({ id: code.id, code: formatCode(code.canonical), tail: code.tail })) }) ?? []),
    auditStatement(db, actor, 'plan.redeem_code.create', 'redeem_code', batchId,
      { requestId: requestId ?? batchId, purpose: input.purpose, originalRedemptionId: input.originalRedemptionId, renewMonths: input.renewMonths, trafficBytes: input.trafficBytes, activationWindowSeconds: input.activationWindowSeconds, planId: input.planId, quantity: input.quantity, maxUses: input.maxUses, perUserLimit: input.perUserLimit, durationMode: duration.mode, ...extra?.auditDetail }, stamp),
  ]
  try {
    await db.batch(statements)
  } catch (error) {
    if (planBatchAborted(error)) throw notAssignable()
    if (error instanceof Error && error.message.includes('redeem_codes.digest_key_version')) {
      throw conflict()
    }
    throw error
  }
  return { batchId, codes: issued.map(code => ({ id: code.id, code: formatCode(code.canonical), tail: code.tail })) }
}

// Code search/filter predicate shared by the list and count queries so the
// reported total matches the filtered set.
const codeFilters = `WHERE (? IS NULL OR c.plan_id=?) AND (? IS NULL OR coalesce(b.purpose,'create')=?)
    AND (? IS NULL OR instr(lower(coalesce(p.name, '')), lower(?))>0 OR instr(c.tail, ?)>0 OR instr(lower(coalesce(c.remark, '')), lower(?))>0)
    AND (? IS NULL OR ?=CASE
      WHEN c.enabled=0 OR b.disabled_at IS NOT NULL THEN 'disabled'
      WHEN c.valid_until IS NOT NULL AND c.valid_until<=? THEN 'expired'
      WHEN c.used_count>=c.max_uses THEN 'exhausted'
      ELSE 'active' END)`

const codeJoins = `FROM redeem_codes c LEFT JOIN plan_definitions p ON p.id=c.plan_id
    LEFT JOIN p5_redeem_batches b ON b.id=c.p5_batch_id`

function codeFilterBinds(page: { planId?: string; search?: string; purpose?: Purpose; status?: 'active' | 'disabled' | 'expired' | 'exhausted' }, now: number) {
  const planId = page.planId ?? null
  const search = page.search ? page.search : null
  return [planId, planId, page.purpose ?? null, page.purpose ?? null, search, search, search, search,
    page.status ?? null, page.status ?? null, now] as const
}

export async function listRedeemCodes(db: D1Database, page: { limit: number; offset: number; planId?: string; search?: string;
  purpose?: Purpose; status?: 'active' | 'disabled' | 'expired' | 'exhausted' }, now = Date.now()) {
  const rows = await db.prepare(`SELECT c.id, c.tail, c.plan_id, c.duration_mode, c.duration_seconds, c.valid_from, c.valid_until,
    c.max_uses, c.used_count, c.per_user_limit, c.enabled, c.remark, c.batch_id, c.p5_snapshot_id, b.purpose, b.renew_months, b.traffic_bytes, b.activation_window_seconds, b.disabled_at, p.name AS plan_name
    ${codeJoins}
    ${codeFilters}
    ORDER BY c.id LIMIT ? OFFSET ?`)
    .bind(...codeFilterBinds(page, now), page.limit, page.offset)
    .all<RedeemCodeRow & CodeMetadata & { plan_name: string | null }>()
  return rows.results.map(row => ({ ...maskRedeemCode(row), planName: row.plan_name }))
}

export async function countRedeemCodes(db: D1Database, page: { planId?: string; search?: string;
  purpose?: Purpose; status?: 'active' | 'disabled' | 'expired' | 'exhausted' }, now = Date.now()) {
  const row = await db.prepare(`SELECT count(*) AS count ${codeJoins} ${codeFilters}`)
    .bind(...codeFilterBinds(page, now)).first<number>('count')
  return row ?? 0
}

export async function updateRedeemCode(db: D1Database, id: string, input: z.infer<typeof updateRedeemInput>, actor: string,
  auditDetail?: Record<string, unknown>) {
  const row = await redeemCodes.get(db, id)
  if (!row) throw subscriptionNotFound()
  const enabled = input.enabled === undefined ? row.enabled : Number(input.enabled) as 0 | 1
  const note = input.remark === undefined ? row.remark : input.remark
  await commit(db, [
    requireInBatch(db, 'EXISTS (SELECT 1 FROM redeem_codes WHERE id=?)', id),
    db.prepare('UPDATE redeem_codes SET enabled=?, remark=? WHERE id=?').bind(enabled, note, id),
    auditStatement(db, actor, 'plan.redeem_code.update', 'redeem_code', id, { enabled: enabled === 1, ...auditDetail }),
  ])
  return maskRedeemCode({ ...row, enabled, remark: note })
}

export async function archiveRedeemCode(db: D1Database, id: string, actor: string, auditDetail?: Record<string, unknown>) {
  const row = await redeemCodes.get(db, id)
  if (!row) throw subscriptionNotFound()
  const history = await db.prepare('SELECT 1 AS present FROM redemptions WHERE code_id=? LIMIT 1').bind(id).first()
  const retain = history !== null || row.used_count > 0
  if (!retain) {
    try {
      await commit(db, [
        requireInBatch(db, `EXISTS (SELECT 1 FROM redeem_codes WHERE id=? AND used_count=0)
          AND NOT EXISTS (SELECT 1 FROM redemptions WHERE code_id=?)`, id, id),
        db.prepare('DELETE FROM redeem_codes WHERE id=? AND used_count=0').bind(id),
        auditStatement(db, actor, 'plan.redeem_code.delete', 'redeem_code', id, auditDetail ?? {}),
      ])
      return { archived: false as const }
    } catch (error) {
      if (!planBatchAborted(error)) throw error
    }
  }
  await commit(db, [
    requireInBatch(db, 'EXISTS (SELECT 1 FROM redeem_codes WHERE id=?)', id),
    db.prepare('UPDATE redeem_codes SET enabled=0 WHERE id=?').bind(id),
    auditStatement(db, actor, 'plan.redeem_code.archive', 'redeem_code', id, auditDetail ?? {}),
  ], () => subscriptionNotFound())
  return { archived: true as const, code: maskRedeemCode({ ...row, enabled: 0 }) }
}

export async function disableRedeemBatch(db: D1Database, id: string, actor: string, requestId: string, now = Date.now(),
  auditDetail?: Record<string, unknown>) {
  await limitPlanCodeGeneration(db, actor)
  if (!await db.prepare('SELECT 1 AS found FROM p5_redeem_batches WHERE id=?').bind(id).first()) throw subscriptionNotFound()
  const audit = auditStatement(db, actor, 'plan.redeem_batch.disable', 'redeem_batch', id,
    { requestId, batchId: id, beforeDisabledAt: null, afterDisabledAt: now, ...auditDetail }, new Date(now).toISOString())
  try {
    await db.batch([
      db.prepare('UPDATE p5_redeem_batches SET disabled_at=? WHERE id=? AND disabled_at IS NULL').bind(now, id),
      requireInBatch(db, 'changes()=1'),
      audit,
    ])
  } catch (error) {
    if (!planBatchAborted(error)) throw error
  }
}

export async function listCodeRedemptions(db: D1Database, codeId: string, page: { limit: number; offset: number; purpose?: Purpose }) {
  if (!await redeemCodes.get(db, codeId)) throw subscriptionNotFound()
  const rows = await db.prepare(`SELECT r.id, r.code_id, r.user_id, r.user_plan_id, r.redeemed_at, r.request_id,
    u.username AS username, i.status AS instance_status, i.expires_at AS expires_at, p.name AS plan_name,
    e.target_id, coalesce(e.purpose,'create') AS purpose, e.before_expiry, e.after_expiry, g.id AS grant_id, g.bytes, g.revoked_at
    FROM redemptions r LEFT JOIN p5_redemption_effects e ON e.redemption_id=r.id
    LEFT JOIN p5_traffic_grants g ON g.redemption_id=r.id
    LEFT JOIN users u ON u.id=r.user_id
    LEFT JOIN user_plans i ON i.id=coalesce(e.target_id,r.user_plan_id) AND i.user_id=r.user_id
    LEFT JOIN plan_definitions p ON p.id=i.plan_id
    WHERE r.code_id=? AND (? IS NULL OR coalesce(e.purpose,'create')=?) ORDER BY r.redeemed_at, r.id LIMIT ? OFFSET ?`)
    .bind(codeId, page.purpose ?? null, page.purpose ?? null, page.limit, page.offset)
    .all<Pick<RedemptionRow, 'id' | 'code_id' | 'user_id' | 'user_plan_id' | 'redeemed_at' | 'request_id'> & {
      grant_id: string | null; bytes: number | null; revoked_at: number | null
      target_id: string | null; purpose: Purpose; before_expiry: number | null; after_expiry: number | null
      username: string | null; instance_status: string | null; expires_at: number | null; plan_name: string | null
    }>()
  return rows.results.map(row => ({
    id: row.id, codeId: row.code_id, userId: row.user_id, userPlanId: row.user_plan_id,
    purpose: row.purpose, targetInstanceId: row.target_id, beforeExpiry: row.before_expiry, afterExpiry: row.after_expiry,
    grantId: row.grant_id, addedBytes: row.bytes, revokedAt: row.revoked_at,
    redeemedAt: row.redeemed_at, requestId: row.request_id,
    username: row.username, instanceStatus: row.instance_status, expiresAt: row.expires_at, planName: row.plan_name,
  }))
}

export async function countCodeRedemptions(db: D1Database, codeId: string, page: { purpose?: Purpose }) {
  if (!await redeemCodes.get(db, codeId)) throw subscriptionNotFound()
  const row = await db.prepare(`SELECT count(*) AS count FROM redemptions r
    LEFT JOIN p5_redemption_effects e ON e.redemption_id=r.id
    WHERE r.code_id=? AND (? IS NULL OR coalesce(e.purpose,'create')=?)`)
    .bind(codeId, page.purpose ?? null, page.purpose ?? null).first<number>('count')
  return row ?? 0
}

export type LoadedCode = RedeemCodeRow & CodeMetadata & { config_json: string | null; plan_duration_seconds: number | null; plan_name: string; plan_enabled: number }

export async function findRedeemCode(env: RedeemEnv, normalized: string) {
  const { keys } = await readKeyring(env.REDEMPTION_HMAC_KEYS)
  const digests = await Promise.all([...keys].map(async ([version, key]) => [version, await codeDigest(key, normalized)] as const))
  const matches = digests.map(() => '(c.digest_key_version=? AND c.code_digest=?)').join(' OR ')
  const found = await env.DB.prepare(`SELECT c.*, p.duration_seconds AS plan_duration_seconds, p.name AS plan_name, p.enabled AS plan_enabled,
    b.purpose, b.renew_months, b.traffic_bytes, b.activation_window_seconds, b.disabled_at, s.config_json
    FROM redeem_codes c JOIN plan_definitions p ON p.id=c.plan_id
    LEFT JOIN p5_redeem_batches b ON b.id=c.p5_batch_id
    LEFT JOIN p5_plan_snapshots s ON s.id=c.p5_snapshot_id AND s.plan_id=c.plan_id AND s.id=b.plan_snapshot_id
    WHERE ${matches}`)
    .bind(...digests.flat()).all<LoadedCode>()
  if (found.results.length !== 1) return null
  const row = found.results[0]
  const key = keys.get(row.digest_key_version)
  if (!key || !await matchesCodeTag(key, normalized)) return null
  return row
}

function codeOpen(code: LoadedCode, now: number) {
  return code.enabled === 1 && code.disabled_at === null
    && (code.valid_from === null || code.valid_from <= now)
    && (code.valid_until === null || code.valid_until > now)
}

async function userRedemptionCount(db: D1Database, codeId: string, userId: string) {
  const count = await db.prepare('SELECT count(*) AS count FROM redemptions WHERE code_id=? AND user_id=?')
    .bind(codeId, userId).first<number>('count')
  return count ?? 0
}

export type RedeemedGrant = {
  purpose?: Purpose
  effect?: Effect
  replayed: boolean
  redemptionId: string
  token: string | null
  instance: UserPlanRow & ActivationFields
  planName: string
  planEnabled: number
}

type SavedRedeem = {
  redemption_id: string
  code_id: string
  request_fingerprint: string | null
  effect_purpose: Purpose | null
  grant_id: string | null
  added_bytes: number | null
  quota_bytes: number | null
  before_expiry: number | null
  after_expiry: number | null
  plan_name: string
  plan_enabled: number
} & UserPlanRow & ActivationFields

async function readSaved(db: D1Database, userId: string, requestId: string) {
  return db.prepare(`SELECT r.id AS redemption_id, r.code_id, r.request_fingerprint, i.*,
    a.deadline_at, a.activated_at, g.id AS grant_id, g.bytes AS added_bytes,
    (SELECT json_extract(detail, '$.quotaBytes') FROM audit_logs
      WHERE target_id=g.id AND target_type='traffic_grant' AND action='plan.traffic_grant.create') AS quota_bytes,
    e.purpose AS effect_purpose, e.before_expiry, e.after_expiry, p.name AS plan_name, p.enabled AS plan_enabled
    FROM redemptions r LEFT JOIN p5_redemption_effects e ON e.redemption_id=r.id
    LEFT JOIN user_plans i ON i.id=coalesce(e.target_id,r.user_plan_id) AND i.user_id=r.user_id
    LEFT JOIN plan_definitions p ON p.id=i.plan_id
    LEFT JOIN p5_instance_activations a ON a.instance_id=i.id
    LEFT JOIN p5_traffic_grants g ON g.redemption_id=r.id
    WHERE r.user_id=? AND r.request_id=?`).bind(userId, requestId).first<SavedRedeem>()
}

async function replayGrant(env: RedeemEnv, saved: SavedRedeem, code: string | null, target?: string, region?: string): Promise<RedeemedGrant> {
  if (!code) throw idempotencyConflict()
  if (saved.request_fingerprint) {
    const key = await fingerprintKey(env)
    if (!await crypto.subtle.verify('HMAC', key, fromBase64Url(saved.request_fingerprint),
      fingerprintInput(code, saved.effect_purpose ?? 'create', target, region))) throw idempotencyConflict()
  } else if (target !== undefined || (await findRedeemCode(env, code))?.id !== saved.code_id) {
    throw idempotencyConflict()
  }
  if (!saved.id) throw conflict()
  const tokenRow = saved.effect_purpose || saved.deadline_at != null ? null : await env.DB.prepare(`SELECT * FROM subscription_tokens
    WHERE user_plan_id=? AND scope='package' AND revoked_at IS NULL`).bind(saved.id).first<SubscriptionTokenRow>()
  return {
    purpose: saved.effect_purpose ?? (saved.request_fingerprint ? 'create' : undefined),
    effect: saved.grant_id !== null && saved.added_bytes !== null && saved.quota_bytes !== null
      ? { targetInstanceId: saved.id, grantId: saved.grant_id, addedBytes: saved.added_bytes, quotaBytes: saved.quota_bytes }
      : saved.effect_purpose === 'renew' && saved.before_expiry !== null && saved.after_expiry !== null
      ? { targetInstanceId: saved.id, beforeExpiry: saved.before_expiry, afterExpiry: saved.after_expiry } : undefined,
    replayed: true, redemptionId: saved.redemption_id,
    token: tokenRow ? await revealPlanToken(env, tokenRow) : null,
    instance: saved, planName: saved.plan_name, planEnabled: saved.plan_enabled,
  }
}

const boundCode = `EXISTS (SELECT 1 FROM p5_redeem_batches b JOIN p5_plan_snapshots s ON s.id=b.plan_snapshot_id
    WHERE b.id=redeem_codes.p5_batch_id AND s.id=redeem_codes.p5_snapshot_id AND s.plan_id=redeem_codes.plan_id
    AND b.purpose=? AND b.renew_months IS ? AND b.traffic_bytes IS ? AND b.activation_window_seconds IS ? AND b.disabled_at IS NULL)`

const claimSql = `UPDATE redeem_codes SET used_count=used_count+1
  WHERE id=? AND enabled=1 AND used_count<max_uses
    AND (valid_from IS NULL OR valid_from<=?) AND (valid_until IS NULL OR valid_until>?)
    AND (SELECT count(*) FROM redemptions WHERE code_id=redeem_codes.id AND user_id=?)<per_user_limit
    AND EXISTS (SELECT 1 FROM users WHERE id=? AND enabled=1 AND deleted_at IS NULL)
    AND EXISTS (SELECT 1 FROM plan_definitions WHERE id=redeem_codes.plan_id AND enabled=1 AND archived_at IS NULL
      AND (owner_user_id IS NULL OR owner_user_id=?))
    AND ((p5_batch_id IS NULL AND p5_snapshot_id IS NULL AND ?='create') OR ${boundCode})`

function claim(db: D1Database, code: LoadedCode, userId: string, now: number) {
  const purpose = code.purpose ?? 'create'
  return [
    db.prepare(claimSql).bind(code.id, now, now, userId, userId, userId, purpose, purpose, code.renew_months, code.traffic_bytes, code.activation_window_seconds),
    requireInBatch(db, 'changes()=1'),
  ]
}

export async function redeemStatements(env: RedeemEnv, userId: string, code: LoadedCode, requestId: string, now: number,
  fingerprint: string | null = null, regionPreference?: string, nearRegion?: string) {
  const config = snapshotConfig(code.config_json)
  const expires = config ? expiryForSnapshot(now, config.duration) : grantExpiry(code, code.plan_duration_seconds, now)
  const stamp = new Date(now).toISOString()
  const redemptionId = crypto.randomUUID()
  const grant = await prepareInstanceGrant(env, {
    userId, planId: code.plan_id, regionPreference, nearRegion, startsAt: now, expiresAt: expires, source: 'redeem', sourceId: code.id,
    snapshotId: code.p5_snapshot_id ?? undefined,
    remark: null, actor: userId, action: 'plan.instance.redeem',
    detail: { userId, requestId, purpose: 'create', planId: code.plan_id, codeId: code.id, batchId: code.batch_id, redemptionId, afterExpiry: expires }, stamp,
  })
  const { DB: db } = env
  const deadline = code.activation_window_seconds == null ? null
    : Math.min(now + code.activation_window_seconds * 1000, expires ?? Infinity)
  return {
    grant, redemptionId, deadline,
    statements: [
      ...claim(db, code, userId, now),
      ...grant.statements,
      db.prepare(`INSERT INTO redemptions (id, code_id, user_id, user_plan_id, redeemed_at, request_id, issued_subscription_id, request_fingerprint)
        VALUES (?,?,?,?,?,?,?,?)`).bind(redemptionId, code.id, userId, grant.row.id, stamp, requestId, grant.tokenId, fingerprint),
      ...(deadline === null ? [] : [db.prepare(`INSERT INTO p5_instance_activations
        (instance_id,user_id,redemption_id,deadline_at,created_at) VALUES (?,?,?,?,?)`)
        .bind(grant.row.id, userId, redemptionId, deadline, now)]),
    ],
  }
}

async function checkCode(db: D1Database, userId: string, code: LoadedCode | null, now: number): Promise<LoadedCode> {
  if (!planUserEnabled(await readPlanUser(db, userId))) throw subscriptionNotFound()
  if (!code || !codeOpen(code, now)
    || ((code.p5_batch_id || code.p5_snapshot_id) && !code.config_json)) {
    await recordPlanRedeemFailure(db)
    throw codeInvalid()
  }
  if (code.used_count >= code.max_uses) throw codeExhausted()
  if (await userRedemptionCount(db, code.id, userId) >= code.per_user_limit) throw codeUserLimit()
  return code
}

async function requireAssignable(db: D1Database, code: LoadedCode, userId: string) {
  const row = await db.prepare(`SELECT 1 AS present FROM plan_definitions WHERE id=? AND enabled=1 AND archived_at IS NULL
    AND (owner_user_id IS NULL OR owner_user_id=?)`).bind(code.plan_id, userId).first()
  if (!row) throw notAssignable()
}

type Target = UserPlanRow & ActivationFields & { name: string; plan_enabled: number; archived_at: string | null; snapshot_plan_id: string | null; config_json: string | null; granted_bytes: number }
const targetSql = `SELECT i.*, p.name, p.enabled AS plan_enabled, p.archived_at, s.plan_id AS snapshot_plan_id, s.config_json, a.deadline_at, a.activated_at,
  ${openTrafficBytes('i.id')} AS granted_bytes
  FROM user_plans i JOIN plan_definitions p ON p.id=i.plan_id
  LEFT JOIN p5_plan_snapshots s ON s.id=i.p5_snapshot_id AND s.plan_id=i.plan_id
  LEFT JOIN p5_instance_activations a ON a.instance_id=i.id
  WHERE i.user_id=? AND (p.owner_user_id IS NULL OR p.owner_user_id=i.user_id)`

async function loadTarget(db: D1Database, userId: string, target: string) {
  const row = await db.prepare(`${targetSql} AND i.id=?`).bind(userId, target).first<Target>()
  if (!row) throw subscriptionNotFound()
  return row
}

function checkTarget(row: Target, code: LoadedCode, now: number) {
  if (row.plan_id !== code.plan_id) throw ineligible()
  if (row.archived_at !== null) throw targetError('TARGET_ARCHIVED', '此套餐已归档，请联系管理员')
  if (row.status === 'revoked') throw targetError('TARGET_REVOKED', '此套餐已撤销')
  if (row.status === 'paused') throw targetError('TARGET_PAUSED', '此套餐已暂停')
  if (row.starts_at > now || (row.deadline_at != null && row.activated_at == null)) throw targetError('ACTIVATION_REQUIRED', '请先激活此套餐')
  if (row.expires_at !== null && row.expires_at <= now) throw targetError('TARGET_EXPIRED', '这份套餐已到期，请选择仍有效的套餐')
  if (row.plan_enabled !== 1) throw ineligible()
}

function renewalEffect(row: Target, code: LoadedCode, now: number): RenewalEffect {
  checkTarget(row, code, now)
  const beforeExpiry = row.expires_at
  if (beforeExpiry === null) throw targetError('TARGET_PERMANENT', '永久套餐无需续期')
  if (row.snapshot_plan_id !== row.plan_id || code.renew_months === null) throw ineligible()
  const afterExpiry = expiryFromDuration(beforeExpiry, { unit: 'month', value: code.renew_months })
  checkWindow(beforeExpiry, afterExpiry)
  return { targetInstanceId: row.id, beforeExpiry, afterExpiry }
}

export async function previewPlanRedeem(env: RedeemEnv, userId: string, rawCode: string, address: string | undefined,
  sessionVersion: number, target?: string, now = Date.now()) {
  await limitPlanRedeem(env.DB, userId, address, sessionVersion)
  const normalized = normalizeCode(rawCode)
  const code = await checkCode(env.DB, userId, normalized ? await findRedeemCode(env, normalized) : null, now)
  const purpose = code.purpose ?? 'create'
  const config = snapshotConfig(code.config_json)
  if (purpose === 'create') {
    const template = (await readPlanTemplates(env.DB, [code.plan_id])).get(code.plan_id)
    if (target !== undefined) throw ineligible()
    await requireAssignable(env.DB, code, userId)
    return { purpose, summary: config ?? { name: code.plan_name, reconciliationPending: true }, candidates: [], activationWindowSeconds: code.activation_window_seconds, ...(template && { regions: regions(template) }) }
  }
  const predict = (row: Target) => purpose === 'renew' ? renewalEffect(row, code, now) : trafficPrediction(row, code, now)
  const prediction = target === undefined ? undefined : predict(await loadTarget(env.DB, userId, target))
  const { results } = await env.DB.prepare(`${targetSql} AND i.plan_id=?
    AND p.enabled=1 AND p.archived_at IS NULL AND i.status='active' AND i.starts_at<=?
    AND (i.expires_at>? OR (i.expires_at IS NULL AND ?='traffic'))
    AND ${activationAllowed('i.id')}
    ORDER BY i.expires_at,i.id`).bind(userId, code.plan_id, now, now, purpose).all<Target>()
  const candidates = results.flatMap(row => {
    try {
      return [{ id: row.id, name: row.name, ...predict(row) }]
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) return []
      throw error
    }
  })
  return { purpose, summary: config, renewMonths: code.renew_months, trafficBytes: code.traffic_bytes, candidates, prediction }
}

function prepareRenewal(db: D1Database, userId: string, code: LoadedCode, target: Target, effect: RenewalEffect,
  requestId: string, fingerprint: string, now: number) {
  const redemptionId = crypto.randomUUID()
  const stamp = new Date(now).toISOString()
  return {
    redemptionId,
    statements: [
      ...claim(db, code, userId, now),
      db.prepare(`UPDATE user_plans SET expires_at=?,version=version+1,updated_at=?
        WHERE id=? AND user_id=? AND plan_id=? AND version=? AND status='active' AND starts_at<=? AND expires_at=?
        AND expires_at>? AND ${activationAllowed('user_plans.id')} AND EXISTS (SELECT 1 FROM p5_plan_snapshots s WHERE s.id=user_plans.p5_snapshot_id
          AND s.plan_id=user_plans.plan_id)`).bind(effect.afterExpiry, stamp, target.id, userId,
        code.plan_id, target.version, now, effect.beforeExpiry, now),
      requireInBatch(db, 'changes()=1'),
      db.prepare(`INSERT INTO redemptions (id,code_id,user_id,redeemed_at,request_id,request_fingerprint)
        VALUES (?,?,?,?,?,?)`).bind(redemptionId, code.id, userId, stamp, requestId, fingerprint),
      db.prepare(`INSERT INTO p5_redemption_effects
        (redemption_id,target_id,user_id,purpose,request_fingerprint,created_at,before_expiry,after_expiry)
        VALUES (?,?,?,'renew',?,?,?,?)`).bind(redemptionId, target.id, userId, fingerprint, now, effect.beforeExpiry, effect.afterExpiry),
      auditStatement(db, userId, 'plan.instance.redeem_renew', 'user_plan', target.id,
        { requestId, batchId: code.p5_batch_id, codeId: code.id, redemptionId, purpose: 'renew', ...effect }, stamp),
    ],
  }
}

function trafficPrediction(row: Target, code: LoadedCode, now: number) {
  checkTarget(row, code, now)
  const addedBytes = code.traffic_bytes!
  return { targetInstanceId: row.id, addedBytes, ...trafficQuota(row.config_json, row.granted_bytes, addedBytes) }
}

function prepareTraffic(db: D1Database, userId: string, code: LoadedCode, target: Target, requestId: string,
  fingerprint: string, now: number) {
  const { beforeQuotaBytes, ...prediction } = trafficPrediction(target, code, now)
  const effect: TrafficEffect = { ...prediction, grantId: crypto.randomUUID() }
  const redemptionId = crypto.randomUUID()
  const stamp = new Date(now).toISOString()
  return {
    redemptionId, effect,
    statements: [
      ...claim(db, code, userId, now),
      db.prepare(`UPDATE user_plans SET version=version+1,updated_at=?
        WHERE id=? AND user_id=? AND plan_id=? AND version=? AND status='active' AND starts_at<=?
        AND (expires_at IS NULL OR expires_at>?) AND ${activationAllowed('user_plans.id')}
        AND ${openTrafficBytes('user_plans.id')}=?
        AND EXISTS (SELECT 1 FROM p5_plan_snapshots s WHERE s.id=user_plans.p5_snapshot_id
          AND s.plan_id=user_plans.plan_id AND s.config_json=?
          AND json_extract(s.config_json,'$.quotaBytes') + ${openTrafficBytes('user_plans.id')} <= ?)`)
        .bind(stamp, target.id, userId, code.plan_id, target.version, now, now, target.granted_bytes,
          target.config_json, Number.MAX_SAFE_INTEGER - effect.addedBytes),
      requireInBatch(db, 'changes()=1'),
      db.prepare(`INSERT INTO redemptions (id,code_id,user_id,redeemed_at,request_id,request_fingerprint)
        VALUES (?,?,?,?,?,?)`).bind(redemptionId, code.id, userId, stamp, requestId, fingerprint),
      db.prepare(`INSERT INTO p5_redemption_effects
        (redemption_id,target_id,user_id,purpose,request_fingerprint,created_at)
        VALUES (?,?,?,'traffic',?,?)`).bind(redemptionId, target.id, userId, fingerprint, now),
      db.prepare(`INSERT INTO p5_traffic_grants (id,redemption_id,instance_id,user_id,bytes,granted_at)
        VALUES (?,?,?,?,?,?)`).bind(effect.grantId, redemptionId, target.id, userId, effect.addedBytes, now),
      auditStatement(db, userId, 'plan.traffic_grant.create', 'traffic_grant', effect.grantId,
        { requestId, codeId: code.id, batchId: code.p5_batch_id, redemptionId, beforeQuotaBytes, ...effect }, stamp),
    ],
  }
}

export async function redeemForUser(env: RedeemEnv, userId: string, rawCode: string, requestId: string,
  address: string | undefined, sessionVersion: number, at?: number, targetId?: string, regionPreference?: string, nearRegion?: string): Promise<RedeemedGrant> {
  const db = env.DB
  await limitPlanRedeem(db, userId, address, sessionVersion)
  const normalized = normalizeCode(rawCode)
  const saved = await readSaved(db, userId, requestId)
  if (saved) return replayGrant(env, saved, normalized, targetId, regionPreference)
  let now = at ?? Date.now()
  let code = await checkCode(db, userId, normalized ? await findRedeemCode(env, normalized) : null, now)
  const purpose = code.purpose ?? 'create'
  if (code.p5_batch_id && env.P5_REDEMPTION_WRITES_ENABLED === 'false') throw unavailable()
  if (purpose !== 'create' && targetId === undefined) throw targetRequired()
  if (purpose === 'create' && targetId !== undefined) throw ineligible()
  const fingerprint = code.p5_batch_id ? toBase64Url(new Uint8Array(await crypto.subtle.sign('HMAC',
    await fingerprintKey(env), fingerprintInput(normalized!, purpose, targetId, regionPreference)))) : null
  for (let attempt = 0; attempt < 3; attempt += 1) {
    now = at ?? Date.now()
    const target = targetId === undefined ? null : await loadTarget(db, userId, targetId)
    const renewalEffectValue = target && purpose === 'renew' ? renewalEffect(target, code, now) : undefined
    if (!target) await requireAssignable(db, code, userId)
    const renewal = target && renewalEffectValue
      ? prepareRenewal(db, userId, code, target, renewalEffectValue, requestId, fingerprint!, now) : null
    const traffic = target && purpose === 'traffic' ? prepareTraffic(db, userId, code, target, requestId, fingerprint!, now) : null
    const creation = target ? null : await redeemStatements(env, userId, code, requestId, now, fingerprint, regionPreference, nearRegion)
    const prepared = renewal ?? traffic ?? creation!
    const supply = renewal && target && renewalEffectValue ? await allocateInstance(db, {
      userId, planId: code.plan_id, source: 'renew', instanceId: target.id, expiresAt: renewalEffectValue.afterExpiry,
      actor: userId, now, regionPreference, nearRegion,
    }) : []
    try {
      await db.batch([...prepared.statements, ...supply])
    } catch (error) {
      const existing = await readSaved(db, userId, requestId)
      if (existing) return replayGrant(env, existing, normalized, targetId, regionPreference)
      if (!planBatchAborted(error)) throw error
      now = at ?? Date.now()
      code = await checkCode(db, userId, await findRedeemCode(env, normalized!), now)
      if (!target) {
        await requireAssignable(db, code, userId)
        throw conflict()
      }
      const latest = await loadTarget(db, userId, target.id)
      if (purpose === 'traffic') trafficPrediction(latest, code, now)
      else renewalEffect(latest, code, now)
      if (latest.version === target.version || attempt === 2) throw conflict()
      continue
    }
    return {
      purpose: code.p5_batch_id ? purpose : undefined, effect: traffic?.effect ?? renewalEffectValue,
      replayed: false, redemptionId: prepared.redemptionId, token: creation?.deadline === null ? creation.grant.raw : null,
      instance: target
        ? { ...target, expires_at: renewalEffectValue?.afterExpiry ?? target.expires_at, version: target.version + 1 }
        : { ...creation!.grant.row, deadline_at: creation!.deadline },
      planName: target?.name ?? code.plan_name, planEnabled: code.plan_enabled,
    }
  }
  throw conflict()
}

export function instanceView(grant: RedeemedGrant, nodeCount: number, now = Date.now()) {
  const row: PlanInstance = { ...grant.instance, name: grant.planName, plan_enabled: grant.planEnabled }
  return {
    ...(grant.purpose ? { purpose: grant.purpose } : {}),
    ...(grant.effect ? { effect: grant.effect } : {}),
    replayed: grant.replayed,
    redemptionId: grant.redemptionId,
    ...(grant.token ? { token: grant.token } : {}),
    instance: {
      id: row.id, planId: row.plan_id, name: row.name, status: instanceDisplayStatus(row, now),
      startsAt: row.starts_at, expiresAt: row.expires_at, source: row.source, nodeCount, ...activationView(row, now),
    },
  }
}
