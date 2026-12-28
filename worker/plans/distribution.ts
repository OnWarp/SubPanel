import { grantFailureMessages, type GrantReason, type GrantResult } from '../../shared/distribution.js'
import { prepareSlot } from '../providers/pools/allocation.js'
import { live, regions, type Template } from '../providers/pools/model.js'
import { ApiError } from '../platform/api-error.js'
import { requireInBatch } from './service.js'

export class DistributionFailure extends ApiError {
  readonly reasonCode: GrantReason
  readonly instanceId: string | null
  readonly region: string | null

  constructor(reasonCode: GrantReason, instanceId: string | null = null, region: string | null = null) {
    super(409, reasonCode, grantFailureMessages[reasonCode])
    this.reasonCode = reasonCode
    this.instanceId = instanceId
    this.region = region
  }

  result(): GrantResult {
    return { instanceId: this.instanceId, status: 'failed', region: this.region, message: this.message, reasonCode: this.reasonCode }
  }
}

export async function readPlanTemplates(db: D1Database, planIds: string[]) {
  const templates = new Map<string, Template>()
  if (!planIds.length || !await db.prepare("SELECT 1 FROM sqlite_schema WHERE name='provider_templates'").first()) return templates
  const { results } = await db.prepare(`SELECT * FROM provider_templates WHERE plan_id IN (SELECT value FROM json_each(?))
    ORDER BY enabled DESC, created_at, id`).bind(JSON.stringify(planIds)).all<Template>()
  for (const template of results) if (!templates.has(template.plan_id!)) templates.set(template.plan_id!, template)
  return templates
}

export async function readGrantResult(db: D1Database, instanceId: string): Promise<GrantResult> {
  const slot = await db.prepare("SELECT 1 FROM sqlite_schema WHERE name='provider_slots'").first()
    ? await db.prepare(`SELECT region,status FROM provider_slots WHERE user_plan_instance_id=?
      ORDER BY (${live}) DESC, created_at DESC,id DESC LIMIT 1`).bind(instanceId).first<{ region: string; status: string }>()
    : null
  if (slot && !['active', 'pending', 'provisioning'].includes(slot.status)) {
    return new DistributionFailure('upstream_error', instanceId, slot.region).result()
  }
  const provisioning = slot?.status === 'pending' || slot?.status === 'provisioning'
  return { instanceId, status: provisioning ? 'provisioning' : 'active', region: slot?.region ?? null,
    message: provisioning ? '套餐正在开通' : '套餐已发放' }
}

export async function allocateInstance(db: D1Database, input: {
  userId: string; planId: string; regionPreference?: string; nearRegion?: string;
  source: 'admin' | 'redeem' | 'renew'; instanceId: string; expiresAt: number | null; actor: string; now: number
}): Promise<D1PreparedStatement[]> {
  const { planId, instanceId, expiresAt, actor, now } = input
  const regionPreference = input.regionPreference || undefined
  const template = (await readPlanTemplates(db, [planId])).get(planId)
  if (!template) {
    return await db.prepare("SELECT 1 FROM sqlite_schema WHERE name='provider_templates'").first()
      ? [requireInBatch(db, 'NOT EXISTS (SELECT 1 FROM provider_templates WHERE plan_id=?)', planId)]
      : []
  }
  const failure = (reason: GrantReason) => new DistributionFailure(reason, input.source === 'renew' ? instanceId : null, regionPreference ?? null)
  if (regionPreference && !regions(template).includes(regionPreference)) throw failure('invalid_region')
  const account = await db.prepare(`SELECT auto_provision_enabled, trim(api_key_encrypted)<>'' AS configured, balance_micro_usd
    FROM provider_accounts WHERE id=?`).bind(template.provider_account_id)
    .first<{ auto_provision_enabled: number; configured: number; balance_micro_usd: number | null }>()
  const stamp = new Date(now).toISOString()
  if (input.source === 'renew') {
    const slot = await db.prepare(`SELECT s.id,s.region,s.status FROM provider_slots s JOIN provider_pools p ON p.id=s.pool_id
      WHERE s.user_plan_instance_id=? AND s.${live} AND p.status IN ('active','provisioning')
      AND (p.cycle_end_at IS NULL OR p.cycle_end_at>?)`).bind(instanceId, stamp)
      .first<{ id: string; region: string; status: string }>()
    if (slot) {
      if (regionPreference && regionPreference !== slot.region) throw failure('invalid_region')
      if (slot.status === 'paused') throw failure('no_stock')
      if (slot.status !== 'active' && !account?.auto_provision_enabled) throw failure('auto_provision_off')
      return [
        requireInBatch(db, `EXISTS (SELECT 1 FROM provider_slots s JOIN provider_pools p ON p.id=s.pool_id
          WHERE s.id=? AND s.status IN ('active','pending','provisioning') AND s.region=? AND p.status IN ('active','provisioning')
          AND (p.cycle_end_at IS NULL OR p.cycle_end_at>?))`, slot.id, slot.region, stamp),
        db.prepare('UPDATE provider_slots SET expires_at=?,updated_at=? WHERE id=?')
          .bind(expiresAt === null ? null : new Date(expiresAt).toISOString(), stamp, slot.id),
      ]
    }
    if (await db.prepare(`SELECT 1 FROM provider_slots WHERE user_plan_instance_id=? AND ${live}`).bind(instanceId).first()) {
      throw failure('no_stock')
    }
  }
  if (!template.enabled) throw failure('no_stock')
  if (!account?.auto_provision_enabled) throw failure('auto_provision_off')
  if (!account.configured) throw failure('upstream_error')
  try {
    const slotId = crypto.randomUUID()
    const { statements } = await prepareSlot({ db, actor }, {
      template, templateId: template.id, userId: input.userId, userPlanInstanceId: instanceId,
      expiry: expiresAt, time: now, region: regionPreference ?? input.nearRegion, exactRegion: regionPreference,
      key: JSON.stringify(['distribution', slotId]), request: JSON.stringify([input.source, instanceId, regionPreference ?? null]),
      slotId, jobId: crypto.randomUUID(),
      beforeCreate() {
        if (account.balance_micro_usd !== null && account.balance_micro_usd / 10000 < template.pool_budget_cents) throw failure('low_balance')
      },
    })
    return [
      requireInBatch(db, `EXISTS (SELECT 1 FROM provider_accounts WHERE id=? AND auto_provision_enabled=1
        AND trim(api_key_encrypted)<>'' AND balance_micro_usd IS ?)`, template.provider_account_id, account.balance_micro_usd),
      ...statements,
    ]
  } catch (error) {
    if (error instanceof ApiError && error.code === 'PROVIDER_POOL_QUOTA_EXCEEDED') throw failure('no_stock')
    throw error
  }
}
