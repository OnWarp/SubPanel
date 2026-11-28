import { auditStatement } from '../admin/audit.js'
import { requireUnifiedSubscription } from './user-access.js'
import { commit, definitionStatus, requireInBatch } from '../plans/service.js'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { readJson } from '../platform/http.js'
import { findAccountUserById } from '../accounts/repository.js'
import { userAnchorStatement } from '../db/ensure-users.js'
import { batch } from '../db/db.js'
import { upsertSettingStatement } from '../db/module-switch.js'
import { apiError } from '../platform/api-error.js'
import { archiveDefinitionResponse, createDefinitionResponse, isDefinitionCollectionQuery, listDefinitionsResponse } from '../plans/routes.js'
import { deletePlan, findDefinition, getPlan, getSubscriptionPlanSummary, listPlans, listPublicPlans, operateSubscriptionPlan, planMetadata, planSchema, readTrialSettings, savePlan, trialSchema } from './plans.js'
import { attachTrafficUsage, measuredTrafficForSubscription } from './traffic-usage.js'

export const adminPlanRoutes = new Hono<AppEnv>()
adminPlanRoutes.get('/plans', async (c) => {
  if (isDefinitionCollectionQuery(c.req.query())) return listDefinitionsResponse(c)
  return c.json({ plans: await listPlans(c.env.DB) })
})
adminPlanRoutes.post('/plans', async (c) => {
  const body = await readJson(c, z.unknown())
  if (body && typeof body === 'object' && !Array.isArray(body) && 'nodeGroupIds' in body) return createDefinitionResponse(c, body)
  const parsed = planSchema.safeParse(body)
  if (!parsed.success) throw apiError(422, 'VALIDATION_FAILED', '输入校验失败', parsed.error.flatten())
  const plan = await savePlan(c.env.DB, parsed.data)
  return c.json({ plan }, 201)
})
adminPlanRoutes.put('/plans/:id', async (c) => {
  const plan = await savePlan(c.env.DB,await readJson(c,planSchema),c.req.param('id'))
  return c.json({ plan })
})
adminPlanRoutes.put('/plans/:id/entitlement-template', async c => {
  const db = c.env.DB
  await requireUnifiedSubscription(db)
  const plan = await getPlan(db, c.req.param('id'))
  const { templateId } = await readJson(c, z.strictObject({ templateId: z.uuid() }))
  const [definition, template] = await Promise.all([findDefinition(db, plan.id), findDefinition(db, templateId)])
  if (!template || template.source_type !== 'template' || definitionStatus(template) !== 'enabled' || template.owner_user_id !== null ||
    await db.prepare('SELECT 1 FROM user_plans WHERE plan_id=? LIMIT 1').bind(template.id).first()) {
    throw apiError(409, 'PLAN_TEMPLATE_UNAVAILABLE', '请选择尚未分配的共享授权模板')
  }
  if (!definition) throw apiError(404, 'PLAN_NOT_FOUND', '计划不存在')
  const now = new Date().toISOString()
  await commit(db, [
    requireInBatch(db, `EXISTS (SELECT 1 FROM plan_definitions WHERE id=? AND version=?)
      AND EXISTS (SELECT 1 FROM plan_definitions WHERE id=? AND version=?)
      AND NOT EXISTS (SELECT 1 FROM user_plans WHERE plan_id=?)
      AND NOT EXISTS (SELECT 1 FROM plan_definitions
        WHERE json_extract(CASE WHEN json_valid(remark) THEN remark END,'$.legacy_template_id')=?
          OR (id=? AND json_extract(CASE WHEN json_valid(remark) THEN remark END,'$.legacy_template_id') IS NOT NULL))`,
    definition.id, definition.version, template.id, template.version, template.id, template.id, definition.id),
    db.prepare('UPDATE plan_definitions SET remark=?,version=version+1,updated_at=? WHERE id=?')
      .bind(JSON.stringify({ ...planMetadata(definition.remark), legacy_template_id: template.id }), now, definition.id),
    auditStatement(db, c.get('principal').id, 'subscription.plan_policy.link', 'plan', plan.id,
      { templateId, requestId: crypto.randomUUID() }, now),
  ], () => apiError(409, 'PLAN_TEMPLATE_CONFLICT', '模板或计划已关联'))
  return c.json({ templateId, planId: plan.id })
})
adminPlanRoutes.delete('/plans/:id', async (c) => {
  const text = await c.req.text()
  let body: unknown = {}
  if (text.trim()) {
    try { body = JSON.parse(text) } catch { throw apiError(400, 'INVALID_JSON', 'JSON 格式无效') }
  }
  if (body && typeof body === 'object' && !Array.isArray(body) && typeof (body as { version?: unknown }).version === 'number') {
    return archiveDefinitionResponse(c, c.req.param('id'), body)
  }
  await deletePlan(c.env.DB, c.req.param('id'))
  return c.body(null, 204)
})
for (const path of ['/subscriptions/trial', '/entitlements/trial'] as const) {
  adminPlanRoutes.get(path, async (c) => c.json(await readTrialSettings(c.env.DB)))
  adminPlanRoutes.put(path, async (c) => {
    const input = await readJson(c,trialSchema)
    if (input.trialPlanId) {
      const plan = await getPlan(c.env.DB,input.trialPlanId)
      if (!plan.enabled) throw apiError(409,'PLAN_DISABLED','计划已停用')
    }
    const now = new Date().toISOString()
    await batch(c.env.DB,[upsertSettingStatement(c.env.DB,'trial_plan_id',input.trialPlanId,now),upsertSettingStatement(c.env.DB,'trial_days',input.trialDays,now)])
    return c.json(input)
  })
}
const operationSchema = z.object({ action: z.enum(['grant','renew','switch','revoke']), planId: z.string().min(1).optional(), note: z.string().trim().max(2000).default(''), requestId: z.uuid().optional(), expectedRevision: z.number().int().nonnegative().optional() })
for (const path of ['/users/:id/subscription-plan', '/users/:id/entitlement'] as const) {
  adminPlanRoutes.get(path, async (c) => {
    const user = await findAccountUserById(c.env,c.req.param('id'))
    if (!user || user.deletedAt) throw apiError(404,'USER_NOT_FOUND','用户不存在')
    return c.json(await getSubscriptionPlanSummary(c.env.DB,user.id))
  })
  adminPlanRoutes.post(path, async (c) => {
    const input = await readJson(c,operationSchema)
    const user = await findAccountUserById(c.env,c.req.param('id'))
    if (!user || user.deletedAt) throw apiError(404,'USER_NOT_FOUND','用户不存在')
    await userAnchorStatement(c.env.DB,user).run()
    const assignment = await operateSubscriptionPlan(c.env,user.id,input.action,input.planId,input.note,undefined,c.get('principal').id,input.requestId,input.expectedRevision)
    return c.json(assignment)
  })
}
export const userPlanRoutes = new Hono<AppEnv>()
userPlanRoutes.get('/entitlement', async (c) => {
  const summary = await getSubscriptionPlanSummary(c.env.DB, c.get('principal').id)
  const subscriptionId = summary.current?.id ?? summary.latest?.id ?? null
  const trafficGb = summary.current?.plan.trafficGb ?? summary.latest?.plan.trafficGb ?? 0
  return c.json(attachTrafficUsage(summary, trafficGb, measuredTrafficForSubscription(subscriptionId)))
})

userPlanRoutes.get('/plans', async (c) => c.json({ plans: await listPublicPlans(c.env.DB) }))
