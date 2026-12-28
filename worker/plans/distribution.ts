import type { Context } from 'hono'
import { grantFailureMessages, type GrantReason, type GrantResult } from '../../shared/distribution.js'
import type { AppEnv } from '../app-env.js'
import { apiError, ApiError } from '../platform/api-error.js'
import { prepareSlot } from '../providers/pools/allocation.js'
import { live, regions, type Template } from '../providers/pools/model.js'
import { insertJob } from '../providers/pools/queue.js'
import { classified, expiringSoonWindowMs, planName } from './me.js'
import { commit, requireInBatch } from './service.js'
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
    ? await db.prepare(`SELECT region,status,
      status='expired' AND network_number IS NOT NULL AND expires_at>? AS restoring
      FROM provider_slots WHERE user_plan_instance_id=?
      ORDER BY (${live}) DESC, restoring DESC, created_at DESC,id DESC LIMIT 1`)
      .bind(new Date().toISOString(), instanceId).first<{ region: string; status: string; restoring: number }>()
    : null
  const provisioning = slot?.restoring || slot?.status === 'pending' || slot?.status === 'provisioning'
  if (slot && !provisioning && slot.status !== 'active') {
    return new DistributionFailure('upstream_error', instanceId, slot.region).result()
  }
  return { instanceId, status: provisioning ? 'provisioning' : 'active', region: slot?.region ?? null,
    message: provisioning ? '套餐正在开通' : '套餐已发放' }
}

export async function allocateInstance(db: D1Database, input: {
  userId: string; planId: string; regionPreference?: string; nearRegion?: string;
  source: 'admin' | 'redeem' | 'renew' | 'activate'; instanceId: string; expiresAt: number | null; actor: string; now: number
}): Promise<D1PreparedStatement[]> {
  const { planId, instanceId, expiresAt, actor, now } = input
  const regionPreference = input.regionPreference || undefined
  const template = (await readPlanTemplates(db, [planId])).get(planId)
  if (!template) {
    return await db.prepare("SELECT 1 FROM sqlite_schema WHERE name='provider_templates'").first()
      ? [requireInBatch(db, 'NOT EXISTS (SELECT 1 FROM provider_templates WHERE plan_id=?)', planId)]
      : []
  }
  const failure = (reason: GrantReason) => new DistributionFailure(reason, input.source === 'renew' || input.source === 'activate' ? instanceId : null, regionPreference ?? null)
  if (regionPreference && !regions(template).includes(regionPreference)) throw failure('invalid_region')
  const account = await db.prepare(`SELECT auto_provision_enabled, trim(api_key_encrypted)<>'' AS configured, balance_micro_usd
    FROM provider_accounts WHERE id=?`).bind(template.provider_account_id)
    .first<{ auto_provision_enabled: number; configured: number; balance_micro_usd: number | null }>()
  const stamp = new Date(now).toISOString()
  if (input.source === 'renew') {
    // Expiry pauses the upstream network while retaining its quota reservation.
    const restorable = `s.status='expired' AND s.network_number IS NOT NULL
      AND p.status='active' AND p.workspace_number IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM provider_slots other
        WHERE other.user_plan_instance_id=s.user_plan_instance_id AND other.${live})`
    const slot = await db.prepare(`SELECT s.id,s.region,s.status FROM provider_slots s JOIN provider_pools p ON p.id=s.pool_id
      WHERE s.user_plan_instance_id=? AND (s.${live} OR (${restorable})) AND p.status IN ('active','provisioning')
      AND (p.cycle_end_at IS NULL OR p.cycle_end_at>?) ORDER BY s.updated_at DESC, s.id`).bind(instanceId, stamp)
      .first<{ id: string; region: string; status: string }>()
    if (slot) {
      if (regionPreference && regionPreference !== slot.region) throw failure('invalid_region')
      if (slot.status === 'paused') throw failure('no_stock')
      if (slot.status !== 'active' && !account?.auto_provision_enabled) throw failure('auto_provision_off')
      if (slot.status === 'expired' && !account?.configured) throw failure('upstream_error')
      return [
        requireInBatch(db, `EXISTS (SELECT 1 FROM provider_slots s JOIN provider_pools p ON p.id=s.pool_id
          JOIN provider_accounts a ON a.id=p.provider_account_id
          WHERE s.id=? AND (s.status IN ('active','pending','provisioning')
            OR ((${restorable}) AND a.auto_provision_enabled=1 AND trim(a.api_key_encrypted)<>''))
          AND s.region=? AND p.status IN ('active','provisioning')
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

export async function planRegions(db: D1Database, planId: string) {
  try {
    const { results } = await db.prepare(`SELECT DISTINCT r.value AS region FROM provider_templates t,
      json_each(t.candidate_regions) r WHERE t.plan_id=? AND t.enabled=1 AND r.type='text'`)
      .bind(planId).all<{ region: string }>()
    return results.length ? { regions: results.map(row => row.region) } : {}
  } catch (error) {
    if (error instanceof Error && /no such table: (main\.)?provider_templates/.test(error.message)) return {}
    throw error
  }
}

type ProductRow = {
  id: string; definition_id: string | null; plan_name: string | null; display_status: string
  expires_at: number | null; region: string | null; quota: number | null; used: number | null
  devices: number | null; slot: string | null; pool: string | null; state: string | null
  poolStatus: string | null; cycle: string | null; choices: string; automatic: number | null
  available: number; enabled: number; configured: number
}

// Keep one row per entitlement, even after failed attempts or a replacement.
const products = `${classified}
 SELECT i.*, s.id AS slot, s.pool_id AS pool, s.status AS state, s.region,
 s.traffic_quota_bytes AS quota, s.device_limit AS devices,
 CASE WHEN s.last_synced_at IS NOT NULL OR s.used_bytes>0 THEN s.used_bytes END AS used,
 p.cycle_start_at AS cycle, p.status AS poolStatus, a.auto_provision_enabled AS automatic,
 (p.workspace_number IS NOT NULL AND s.network_number IS NOT NULL AND p.used_bytes<p.allowance_bytes
   AND t.enabled AND pt.enabled AND a.status<>'failed' AND trim(a.api_key_encrypted)<>'') AS available,
 EXISTS(SELECT 1 FROM provider_templates x WHERE x.plan_id=i.plan_id) AS configured,
 EXISTS(SELECT 1 FROM provider_templates x JOIN provider_accounts b ON b.id=x.provider_account_id
   WHERE x.plan_id=i.plan_id AND x.enabled AND b.auto_provision_enabled) AS enabled,
 (SELECT json_group_array(DISTINCT r.value) FROM provider_templates x, json_each(x.candidate_regions) r
   WHERE x.enabled AND r.type='text' AND ((s.id IS NULL AND x.plan_id=i.plan_id)
     OR (x.id=s.template_id AND r.value IN (SELECT value FROM json_each(pt.candidate_regions))))) AS choices
 FROM classified i LEFT JOIN provider_slots s ON s.id=(
   SELECT v.id FROM provider_slots v WHERE v.user_plan_instance_id=i.id AND v.user_id=?
   AND v.status<>'released' ORDER BY v.status IN ('active','paused','pending','provisioning') DESC,
   v.updated_at DESC, v.id LIMIT 1)
 LEFT JOIN provider_pools p ON p.id=s.pool_id
 LEFT JOIN provider_templates t ON t.id=s.template_id
 LEFT JOIN provider_templates pt ON pt.id=p.template_id
 LEFT JOIN provider_accounts a ON a.id=p.provider_account_id`

const off = '暂未开启自动开通，请联系管理员处理'
const empty = '所选地区暂无库存，请稍后再试或联系管理员'
function status(row: ProductRow) {
  if (row.display_status === 'plan_disabled') return 'paused'
  if (row.display_status !== 'active') return row.display_status
  if (!row.slot) return row.configured ? 'failed' : 'active'
  if (row.state === 'failed' || row.poolStatus === 'failed') return 'failed'
  if (row.state === 'expired') return 'expired'
  if (row.state === 'paused' || ['paused','closed','exhausted'].includes(row.poolStatus ?? '')) return 'paused'
  return row.state === 'active' ? 'active' : 'provisioning'
}

type Reminder = { key: string; type: string; title: string; body: string; id: string }
// In-app delivery is always enabled. Persist the rendered inbox entry atomically,
// without dispatching mail or Telegram. Only newly inserted events match by UUID.
async function inbox(db: D1Database, user: string, reminders: Reminder[], now: number) {
  if (!reminders.length) return
  const json = JSON.stringify(reminders)
  await db.batch([
    db.prepare(`INSERT INTO notification_events(id,event_key,idempotency_key,payload,occurred_at,created_at)
      SELECT value->>'id',value->>'type',value->>'key','{}',?,? FROM json_each(?) WHERE true
      ON CONFLICT(idempotency_key) DO NOTHING`).bind(now, now, json),
    db.prepare(`INSERT INTO notifications(id,event_id,recipient_id,title,body,created_at)
      SELECT e.id,e.id,?,j.value->>'title',j.value->>'body',? FROM json_each(?) j
      JOIN notification_events e ON e.id=(j.value->>'id')`).bind(user, now, json),
    db.prepare(`INSERT INTO notification_deliveries(id,notification_id,channel_id,status,next_attempt_at,
      template_id,template_version,created_at,updated_at)
      SELECT e.id,e.id,'inapp','sent',?,e.event_key,1,?,? FROM json_each(?) j
      JOIN notification_events e ON e.id=(j.value->>'id')`).bind(now, now, now, json),
  ])
}

export async function distribution(db: D1Database, user: string, now = Date.now()) {
  const { results } = await db.prepare(products).bind(now, now, now, user, user).all<ProductRow>()
  const reminders: Reminder[] = []
  const list = results.map(row => {
    const name = planName(row)
    const state = status(row)
    const add = (type: string, cycle: unknown, title: string, body: string) => reminders.push({
      key: JSON.stringify([user,row.id,type,cycle]), type, title, body, id: crypto.randomUUID(),
    })
    if (row.display_status === 'active' && row.expires_at && row.expires_at-now <= expiringSoonWindowMs) {
      add('expiring_soon', row.expires_at, '套餐即将到期', `${name} 将在 ${Math.ceil((row.expires_at-now)/86400000)} 天内到期，请及时续期`)
    }
    if (row.display_status === 'active' && row.quota && row.used !== null && row.used >= row.quota * 0.85) {
      add('quota_near_full', row.cycle ?? new Date(now).toISOString().slice(0,7), '流量即将用完',
        `${name} 本期流量已使用 ${Math.floor(row.used * 100 / row.quota)}%，请留意剩余流量`)
    }
    const automatic = row.automatic ?? row.enabled
    const message = state === 'failed' ? !row.slot && !automatic ? off : '开通失败，请联系管理员处理'
      : state === 'provisioning' && !automatic ? off : undefined
    return { instanceId: row.id, planName: name, region: row.region, expiresAt: row.expires_at,
      trafficGb: row.quota === null ? null : row.quota / 2 ** 30,
      usedGb: row.used === null ? null : row.used / 2 ** 30, deviceLimit: row.devices, status: state,
      ...(row.slot || row.configured ? { regions: JSON.parse(row.choices) as string[], message } : {}) }
  })
  await inbox(db, user, reminders, now)
  return list
}

export async function changeRegion(c: Context<AppEnv>) {
  const db = c.env.DB
  const user = c.get('principal').id
  const now = Date.now()
  const row = await db.prepare(`${products} WHERE i.id=?`).bind(now,now,now,user,user,c.req.param('instanceId')).first<ProductRow>()
  const fail = (reasonCode: string, message: string, code: 404 | 409 | 422 = 409) =>
    c.json({ reasonCode, message, error: { code: reasonCode, message } }, code)
  if (!row?.slot || !row.pool) return fail('invalid_region','找不到可更换地区的套餐，请刷新后重试',404)
  const region = (await c.req.json<{region?: unknown}>().catch(() => null))?.region
  if (typeof region !== 'string' || region === row.region || !JSON.parse(row.choices).includes(region)) {
    return fail('invalid_region','请选择其他可用地区',422)
  }
  if (!row.automatic) return fail('auto_provision_off',off)
  if (status(row) !== 'active' || !row.available || row.poolStatus !== 'active') return fail('no_stock',empty)
  const id = crypto.randomUUID()
  const busy = '暂时无法换地区，请稍后再试'
  await commit(db, [
    requireInBatch(db, `EXISTS(SELECT 1 FROM (${products} WHERE i.id=?) WHERE slot=? AND pool=? AND state='active'
      AND display_status='active' AND poolStatus='active' AND automatic AND available AND region<>?
      AND ? IN (SELECT value FROM json_each(choices)))
      AND NOT EXISTS(SELECT 1 FROM provider_jobs WHERE slot_id=? AND status IN ('queued','running'))`,
    now, now, now, user, user, row.id, row.slot, row.pool, region, region, row.slot),
    insertJob(db, { id, kind: 'migrate_slot', slotId: row.slot, poolId: row.pool, key: id,
      payload: { request: JSON.stringify([region]), region }, now: new Date(now).toISOString() }),
  ], () => apiError(409,'upstream_error',busy))
  return c.json({ status: 'queued', message: '换地区申请已提交，请稍后查看套餐' },202)
}
