import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { auditStatement } from '../../admin/audit.js'
import type { AppEnv } from '../../app-env.js'
import { commit, requireInBatch } from '../../plans/service.js'
import { apiError } from '../../platform/api-error.js'
import { accountClient, readConditional, readTrafficPlans, readUpstream } from '../upstream-read.js'
import { readProviderUsage } from '../usage.js'
import { allocate, createPool } from './allocation.js'
import { conflict, listPools, listSlots, missing, poolView, quotaExceeded, readPool, readSlot, readTemplate,
  regions, reserved, slotStatuses, slotView, templateView, type Template } from './model.js'
import { findJob, insertJob, type SlotOperation } from './queue.js'
import { plannedAllowance } from './scoring.js'

const id = z.string().trim().min(1).max(512)
const region = z.string().trim().min(1).max(80)
const templateInput = z.strictObject({
  planId: id.nullable(),
  accountId: id,
  name: z.string().trim().min(1).max(80),
  billingMode: z.enum(['plan', 'payg']),
  slotsPerPool: z.number().int().positive(),
  slotTrafficBytes: z.number().int().positive(),
  slotDeviceLimit: z.number().int().positive(),
  candidateRegions: z.array(region).min(1).max(20).refine(list => new Set(list).size === list.length),
  trafficPlanNumber: id.nullable(),
  protocolId: id,
  speedOptionId: id,
  ipOptionId: id,
  poolBudgetCents: z.number().int().nonnegative(),
  enabled: z.boolean(),
})
const templateCreate = templateInput.extend({ trafficPlanNumber: id.nullable().default(null), planId: id.nullable().default(null), enabled: z.boolean().default(true) })
const templateUpdate = templateInput.partial()

type TemplateInput = z.output<typeof templateInput>
type AdminContext = Context<AppEnv>

function validate<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input)
  if (!parsed.success) throw apiError(400, 'INVALID_PROVIDER_INPUT', '供应资源参数无效')
  return parsed.data
}

async function body<T>(c: AdminContext, schema: z.ZodType<T>) {
  return validate(schema, await c.req.json().catch(() => null))
}

function writeContext(c: AdminContext) {
  const requestKey = c.req.header('Idempotency-Key')
  return {
    db: c.env.DB, actor: c.get('principal').id,
    requestKey: requestKey === undefined ? undefined : validate(z.string().trim().min(1).max(128), requestKey),
  }
}

function audited<T extends Response>(c: AdminContext, response: T): T {
  c.set('adminActionAudited', true)
  return response
}

async function requireAccount(db: D1Database, id: string) {
  if (!await db.prepare('SELECT id FROM provider_accounts WHERE id=?').bind(id).first()) throw missing('account')
}

const templateSelect = `SELECT t.*, p.traffic_plan_number FROM provider_templates t
  LEFT JOIN provider_template_traffic_plans p ON p.template_id=t.id`
type CatalogTemplate = Template & { traffic_plan_number: string | null }

function invalidSelection(label: string) {
  return apiError(400, 'INVALID_PROVIDER_SELECTION', `请选择目录中可用的${label}`)
}

async function validateSelections(env: AppEnv['Bindings'], input: TemplateInput, prior?: CatalogTemplate) {
  const sameAccount = prior?.provider_account_id === input.accountId
  const sameRegions = sameAccount && JSON.stringify(input.candidateRegions) === JSON.stringify(regions(prior))
  const planChanged = !sameAccount || prior?.billing_mode !== input.billingMode ||
    prior.traffic_plan_number !== input.trafficPlanNumber
  const protocolChanged = !sameRegions || prior?.protocol_id !== input.protocolId
  const speedChanged = !sameRegions || prior?.speed_option_id !== input.speedOptionId
  const ipChanged = !sameAccount || prior.ip_option_id !== input.ipOptionId

  if (planChanged && input.billingMode === 'plan' && !input.trafficPlanNumber) throw invalidSelection('流量方案')
  if (input.billingMode === 'payg' && input.trafficPlanNumber) {
    throw apiError(400, 'INVALID_PROVIDER_SELECTION', '按量计费无需选择流量方案')
  }
  if (!planChanged && !protocolChanged && !speedChanged && !ipChanged) return
  const { client, encrypted } = await accountClient(env, input.accountId)
  const query = { regionId: input.candidateRegions }
  const [plans, protocols, speeds, catalog] = await Promise.all([
    planChanged && input.trafficPlanNumber ? readTrafficPlans(client) : undefined,
    protocolChanged ? readUpstream(() => client.getProtocols(query)) : undefined,
    speedChanged ? readUpstream(async () => readConditional(await client.getSpeedOptions(query))) : undefined,
    ipChanged ? readUpstream(async () => readConditional(await client.getCatalog())) : undefined,
  ])
  if (plans && !plans.plans.some(plan => plan.listed !== false && plan.number === input.trafficPlanNumber)) {
    throw invalidSelection('流量方案')
  }
  if (protocolChanged && !protocols?.protocols?.some(protocol => protocol.id === input.protocolId)) {
    throw invalidSelection('协议')
  }
  if (speedChanged && !input.candidateRegions.every(id => speeds?.regions?.find(region => region.id === id)
    ?.speedOptions?.some(option => option.enabled && option.id === input.speedOptionId))) {
    throw invalidSelection('速率')
  }
  if (ipChanged && !catalog?.ipOptions?.some(option => option.enabled && option.id === input.ipOptionId)) {
    throw invalidSelection('并发 IP 选项')
  }
  return encrypted
}

async function writeTemplate(c: AdminContext, templateId: string, input: TemplateInput, prior?: CatalogTemplate) {
  const { db, actor } = writeContext(c)
  if (input.billingMode === 'payg' && !input.poolBudgetCents) {
    throw apiError(400, 'INVALID_PROVIDER_INPUT', '按量模板需要设置月预算上限')
  }
  if (!Number.isSafeInteger(plannedAllowance(input.slotsPerPool, input.slotTrafficBytes))) throw quotaExceeded()
  await requireAccount(db, input.accountId)
  if (input.planId && !await db.prepare('SELECT id FROM plan_definitions WHERE id=?').bind(input.planId).first()) {
    throw missing('plan')
  }

  const encrypted = await validateSelections(c.env, input, prior)
  const now = new Date(Math.max(Date.now(), prior ? Date.parse(prior.updated_at) + 1 : 0)).toISOString()
  const values = [input.planId, input.accountId, input.name, input.billingMode, input.slotsPerPool, input.slotTrafficBytes,
    input.slotDeviceLimit, JSON.stringify(input.candidateRegions), input.protocolId, input.speedOptionId, input.ipOptionId,
    input.poolBudgetCents, Number(input.enabled), now] as const
  const statements = [
    requireInBatch(db, 'EXISTS (SELECT 1 FROM provider_accounts WHERE id=? AND (? IS NULL OR api_key_encrypted=?))',
      input.accountId, encrypted ?? null, encrypted ?? null),
    requireInBatch(db, '? IS NULL OR EXISTS (SELECT 1 FROM plan_definitions WHERE id=?)', input.planId, input.planId),
  ]
  if (prior) {
    statements.push(
      requireInBatch(db, `EXISTS (SELECT 1 FROM provider_templates WHERE id=? AND updated_at=?)
        AND (? OR NOT EXISTS (SELECT 1 FROM provider_pools WHERE template_id=?))`, templateId, prior.updated_at,
      Number(prior.provider_account_id === input.accountId && prior.billing_mode === input.billingMode), templateId),
      db.prepare(`UPDATE provider_templates SET plan_id=?, provider_account_id=?, name=?, billing_mode=?, slots_per_pool=?,
        slot_traffic_bytes=?, slot_device_limit=?, candidate_regions=?, protocol_id=?, speed_option_id=?, ip_option_id=?,
        pool_budget_cents=?, enabled=?, updated_at=? WHERE id=?`).bind(...values, templateId),
    )
  } else {
    statements.push(db.prepare(`INSERT INTO provider_templates (plan_id, provider_account_id, name, billing_mode, slots_per_pool,
      slot_traffic_bytes, slot_device_limit, candidate_regions, protocol_id, speed_option_id, ip_option_id, pool_budget_cents,
      enabled, updated_at, created_at, id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(...values, now, templateId))
  }
  if (input.trafficPlanNumber) {
    statements.push(db.prepare(`INSERT INTO provider_template_traffic_plans (template_id, traffic_plan_number)
      VALUES (?, ?) ON CONFLICT (template_id) DO UPDATE SET traffic_plan_number=excluded.traffic_plan_number`)
      .bind(templateId, input.trafficPlanNumber))
  } else if (prior?.traffic_plan_number) {
    statements.push(db.prepare('DELETE FROM provider_template_traffic_plans WHERE template_id=?').bind(templateId))
  }
  statements.push(auditStatement(db, actor, `${prior ? 'put' : 'post'}.providers.templates`, 'provider_template', templateId, {}, now))
  await commit(db, statements, conflict)
  return audited(c, c.json({ template: templateView((await db.prepare(templateSelect + ' WHERE t.id=?').bind(templateId).first<CatalogTemplate>())!) }, prior ? 200 : 201))
}

function poolOperation(action: 'pause' | 'resume' | 'close') {
  return async (c: AdminContext) => {
    const { db, actor } = writeContext(c)
    const poolId = c.req.param('poolId')!
    const pool = await readPool(db, poolId)
    if (!pool) throw missing('pool')
    const allowed = {
      pause: ['provisioning', 'active', 'paused'],
      resume: ['paused', 'active', 'provisioning'],
      close: ['provisioning', 'active', 'paused', 'exhausted', 'failed', 'closed'],
    }
    if (!allowed[action].includes(pool.status)) throw conflict()
    const status = { pause: 'paused', resume: pool.workspace_number ? 'active' : 'provisioning', close: 'closed' }[action]
    if (status === pool.status) return c.json({ pool: poolView(pool) })
    const now = new Date().toISOString()
    const statements = [
      requireInBatch(db, `EXISTS (SELECT 1 FROM provider_pools WHERE id=? AND status=?)
        AND NOT EXISTS (SELECT 1 FROM provider_jobs WHERE pool_id=? AND status='running')
        AND (? <> 'close' OR NOT EXISTS (SELECT 1 FROM provider_slots WHERE pool_id=? AND ${reserved}))`,
      poolId, pool.status, poolId, action, poolId),
      db.prepare(`UPDATE provider_pools SET status=?, renew_status=CASE WHEN ?='closed' THEN 'cancelled' ELSE renew_status END,
        updated_at=? WHERE id=?`).bind(status, status, now, poolId),
      auditStatement(db, actor, `post.providers.pools.${action}`, 'provider_pool', poolId, {}, now),
    ]
    if (action === 'close') {
      statements.push(db.prepare(`UPDATE provider_jobs SET status='failed', last_error='POOL_CLOSED', updated_at=?
        WHERE pool_id=? AND status='queued'`).bind(now, poolId))
    }
    await commit(db, statements, conflict)
    return audited(c, c.json({ pool: poolView((await readPool(db, poolId))!) }))
  }
}

const slotTransitions = {
  pause_slot: ['active'],
  resume_slot: ['paused'],
  release_slot: ['pending', 'active', 'paused', 'expired', 'failed'],
  migrate_slot: ['active'],
  rotate_slot: ['active'],
}

function slotOperation(kind: SlotOperation) {
  return async (c: AdminContext) => {
    const { db, actor, requestKey } = writeContext(c)
    const slotId = c.req.param('slotId')!
    const targetRegion = kind === 'migrate_slot' ? (await body(c, z.strictObject({ region }))).region : undefined
    const jobId = crypto.randomUUID()
    const key = JSON.stringify([kind, slotId, requestKey ?? jobId])
    const request = JSON.stringify([targetRegion ?? null])
    const respond = async (id: string, done: boolean) =>
      audited(c, c.json({ slot: slotView((await readSlot(db, slotId))!), jobId: id }, done ? 200 : 202))
    const previous = await findJob(db, key, request)
    if (previous) return respond(previous.id, previous.status === 'done')

    const slot = await readSlot(db, slotId)
    if (!slot) throw missing('slot')
    const pool = (await readPool(db, slot.pool_id))!
    if (!slotTransitions[kind].includes(slot.status)) throw conflict()
    if ((kind === 'resume_slot' || kind === 'migrate_slot' || kind === 'rotate_slot') && pool.status !== 'active') throw conflict()
    const now = new Date().toISOString()
    const localRelease = kind === 'release_slot' && slot.network_number === null && !['active', 'paused'].includes(slot.status)
    const statements = [
      requireInBatch(db, `EXISTS (SELECT 1 FROM provider_slots WHERE id=? AND pool_id=? AND status=? AND network_number IS ?)
        AND EXISTS (SELECT 1 FROM provider_pools WHERE id=? AND status=?)
        AND NOT EXISTS (SELECT 1 FROM provider_jobs WHERE slot_id=? AND
          (status='running' OR (status='queued' AND (?=0 OR kind<>'provision_slot'))))`,
        slotId, slot.pool_id, slot.status, slot.network_number, pool.id, pool.status, slotId, Number(localRelease)),
    ]
    if (targetRegion) {
      const [template, poolTemplate] = await Promise.all([readTemplate(db, slot.template_id), readTemplate(db, pool.template_id)])
      if (!template || !poolTemplate || !regions(template).includes(targetRegion) || !regions(poolTemplate).includes(targetRegion)) {
        throw apiError(400, 'INVALID_PROVIDER_REGION', '所选地区不在候选地区内')
      }
      statements.push(requireInBatch(db, `EXISTS (SELECT 1 FROM provider_templates t, json_each(t.candidate_regions) r WHERE t.id=? AND r.value=?)
        AND EXISTS (SELECT 1 FROM provider_templates t, json_each(t.candidate_regions) r WHERE t.id=? AND r.value=?)`,
      template.id, targetRegion, poolTemplate.id, targetRegion))
    }
    if (localRelease) {
      statements.push(
        db.prepare(`UPDATE provider_jobs SET status='failed', last_error='SLOT_RELEASED', updated_at=?
          WHERE slot_id=? AND kind='provision_slot' AND status='queued'`).bind(now, slotId),
        db.prepare("UPDATE provider_slots SET status='released', updated_at=? WHERE id=?").bind(now, slotId),
      )
    }
    statements.push(insertJob(db, { id: jobId, kind, slotId, poolId: pool.id, key, payload: { request, region: targetRegion }, now }))
    if (localRelease) statements.push(db.prepare("UPDATE provider_jobs SET status='done' WHERE id=?").bind(jobId))
    statements.push(auditStatement(db, actor, `post.providers.slots.${kind.split('_')[0]}`, 'provider_slot', slotId,
      { jobId, ...(targetRegion ? { region: targetRegion } : {}) }, now))
    try {
      await commit(db, statements, conflict)
    } catch (error) {
      const replay = await findJob(db, key, request)
      if (replay) return respond(replay.id, replay.status === 'done')
      throw error
    }
    return respond(jobId, localRelease)
  }
}

export const providerPoolRoutes = new Hono<AppEnv>()
  .get('/templates', async c => {
    const { results } = await c.env.DB.prepare(templateSelect + ' ORDER BY t.created_at, t.id').all<CatalogTemplate>()
    return c.json({ templates: results.map(templateView) })
  })
  .post('/templates', async c => writeTemplate(c, crypto.randomUUID(), await body(c, templateCreate)))
  .put('/templates/:id', async c => {
    const prior = await c.env.DB.prepare(templateSelect + ' WHERE t.id=?').bind(c.req.param('id')).first<CatalogTemplate>()
    if (!prior) throw missing('template')
    const changes = await body(c, templateUpdate)
    const { id: _id, estimatedMonthlyCostCents: poolBudgetCents, ...fields } = templateView(prior)
    return writeTemplate(c, prior.id, {
      ...fields, poolBudgetCents, ...changes,
      trafficPlanNumber: changes.trafficPlanNumber !== undefined ? changes.trafficPlanNumber
        : changes.billingMode === 'payg' ? null : fields.trafficPlanNumber,
    }, prior)
  })
  .delete('/templates/:id', async c => {
    const { db, actor } = writeContext(c)
    const id = c.req.param('id')
    if (!await readTemplate(db, id)) throw missing('template')
    await commit(db, [
      requireInBatch(db, `EXISTS (SELECT 1 FROM provider_templates WHERE id=?)
        AND NOT EXISTS (SELECT 1 FROM provider_pools WHERE template_id=?)
        AND NOT EXISTS (SELECT 1 FROM provider_slots WHERE template_id=?)`, id, id, id),
      db.prepare('DELETE FROM provider_templates WHERE id=?').bind(id),
      auditStatement(db, actor, 'delete.providers.templates', 'provider_template', id),
    ], conflict)
    return audited(c, c.json({ ok: true }))
  })
  .get('/usage', async c => c.json(await readProviderUsage(c.env.DB)))
  .get('/pools/:poolId', async c => {
    const { DB: db } = c.env
    const poolId = c.req.param('poolId')
    const pool = await readPool(db, poolId)
    if (!pool) throw missing('pool')
    return c.json({ pool: poolView(pool), slots: await listSlots(db, poolId, null) })
  })
  .post('/pools/:poolId/pause', poolOperation('pause'))
  .post('/pools/:poolId/resume', poolOperation('resume'))
  .post('/pools/:poolId/close', poolOperation('close'))
  .get('/slots', async c => {
    const status = c.req.query('status')
    const poolId = c.req.query('poolId')
    return c.json({ slots: await listSlots(c.env.DB, poolId ? validate(id, poolId) : null,
      status ? validate(z.enum(slotStatuses), status) : null) })
  })
  .post('/slots/allocate', async c => {
    const input = await body(c, z.strictObject({ templateId: id, userId: id, userPlanInstanceId: id.optional(), region: region.optional() }))
    return audited(c, c.json(await allocate(writeContext(c), input), 201))
  })
  .post('/slots/:slotId/pause', slotOperation('pause_slot'))
  .post('/slots/:slotId/resume', slotOperation('resume_slot'))
  .post('/slots/:slotId/release', slotOperation('release_slot'))
  .post('/slots/:slotId/rotate', slotOperation('rotate_slot'))
  .post('/slots/:slotId/migrate', slotOperation('migrate_slot'))
  .get('/:accountId/pools', async c => {
    const accountId = c.req.param('accountId')
    await requireAccount(c.env.DB, accountId)
    return c.json({ pools: await listPools(c.env.DB, accountId) })
  })
  .post('/:accountId/pools', async c => {
    const { templateId } = await body(c, z.strictObject({ templateId: id }))
    return audited(c, c.json(await createPool(writeContext(c), c.req.param('accountId'), templateId), 201))
  })
  .put('/:accountId/auto-provision', async c => {
    const { db, actor } = writeContext(c)
    const accountId = c.req.param('accountId')
    const { enabled } = await body(c, z.strictObject({ enabled: z.boolean() }))
    await requireAccount(db, accountId)
    await commit(db, [
      requireInBatch(db, 'EXISTS (SELECT 1 FROM provider_accounts WHERE id=?)', accountId),
      db.prepare('UPDATE provider_accounts SET auto_provision_enabled=? WHERE id=?').bind(Number(enabled), accountId),
      auditStatement(db, actor, 'put.providers.auto-provision', 'provider_account', accountId, { enabled }),
    ], conflict)
    return audited(c, c.json({ enabled }))
  })
