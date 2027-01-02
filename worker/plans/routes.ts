import { readOverviewRemoteSources } from '../catalog/source-overview.js'
import { changeRegion, DistributionFailure, distribution, readGrantResult } from './distribution.js'
import { distributionExceptions, distributionOverview } from './distribution-admin.js'
import type { UserPlanRow } from './repository.js'
import { readSubscriptionProviderUsage } from '../providers/usage.js'
import {
  assignUserPlan, previewPlanDefinition, archivePlanDefinition, cancelPlanAssignment, cancelUserPlansBatchRevoke, copyAggregateSubscriptionLink,
  copyUserPlanSubscriptionLink, createPlanAssignment, createPlanDefinition, createRedeemCodes, deletePlanDefinitionPermanent,
  deleteRedeemCode, disableRedeemCodeBatch, duplicatePlanDefinition, listPlanDefinitionUsers, listPlanDefinitions,
  listRedeemCodeRedemptions, listRedeemCodesAction, listUserPlanMembers, listUserPlans, pauseUserPlan, previewPlanAssignment,
  previewUserPlan, readPlanAssignment, readPlanAssignmentVersions, readPlanDefinition,
  readUserPlansBatchRevoke, removeUserPlanMember, renewUserPlan, resetAggregateSubscriptionToken, resetUserPlanToken,
  resumeUserPlan, revokeTrafficGrantAction, revokeUserPlan, revokeUserPlansBatch, updatePlanDefinition, updateRedeemCodeAction,
  updateUserPlan,
} from './admin-actions.js'
import { consumeSensitiveDelivery } from './admin-runtime.js'
import { runPlanRevokes } from './batch-revoke.js'
import { executeWebAction } from '../admin/actions/web.js'
import { assignmentInput, regionPreferenceInput } from './assignment-input.js'
import { recordActivity } from '../activity/events.js'
import { changeMembership, inviteMember, listMembers, listSharedPlans, memberLink, memberNodes } from './memberships.js'
import { assignmentPage, assignmentPreview, assignmentSubmit, runAssignments } from './assignments.js'
import { createInput, definitionFilters, editInput, instanceEditInput, instanceFilters, instanceRenewInput, pagination, versionInput } from './admin-input.js'
import { limitPlanRequest } from './redeem-limits.js'
import { readUserMailView, saveUserMailOptOut } from '../notifications/user-mail.js'
import { userMailItemOptions } from '../../shared/user-settings-registry.js'
import { activateInstance } from './activation.js'
import { activationView, hasOnlyActivationGatedPlans } from './activation-state.js'
import { readTrafficLedgers } from './traffic-grants.js'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { requireAuth } from '../accounts/auth.js'
import { subscriptionNotFound } from '../delivery/user-access.js'
import { readSiteName, subscriptionDisplayName } from '../delivery/subscription-naming.js'
import { DomainService } from '../domains/domain-service.js'
import { readJson } from '../platform/http.js'
import { apiError } from '../platform/api-error.js'
import { instanceDisplayStatus, listInstances, planUserEnabled, readPlanUser } from './entitlements.js'
import { generateRedeemInput, instanceView, previewPlanRedeem, redeemForUser, redeemPurposes, updateRedeemInput, type RedeemedGrant } from './redeem.js'
import { listMyPlans, planFilters, planListItem, readMyPlanDetail, readOverview, readPlanPage, readPlanSummary, type PlanFilter } from './me.js'
import { changeToken, listActiveTokens } from './service.js'
import { resolveForApi } from './resolve-api.js'
import {
  listPlanNodeCandidatesAction, listPlanNodesAction,
  updatePlanNodesAction, updatePlanOutboundRenameAction, updatePlanSourceRulesAction,
} from './plan-node-admin-actions.js'
import { planSourceRuleInputSchema } from './plan-nodes.js'
import { regionLabelSchema, renameRuleSchema } from '../catalog/node-rules.js'
export { resolveForApi } from './resolve-api.js'

const id = z.string().min(1).max(512)
function parsePage<T extends z.ZodType>(schema: T, query: Record<string, string>): z.output<T> {
  const result = schema.safeParse(query)
  if (!result.success) throw apiError(400, 'INVALID_INPUT', '分页参数无效')
  return result.data
}

const redeemPurposeFilters = pagination.extend({ purpose: z.enum(redeemPurposes).optional() })
const redeemCodeFilters = redeemPurposeFilters.extend({
  planId: id.optional(),
  status: z.enum(['active', 'disabled', 'expired', 'exhausted']).optional(),
})

export const adminPhase3Routes = new Hono<AppEnv>()

function wakeAssignments(c: Context<AppEnv>) {
  c.executionCtx.waitUntil(runAssignments(c.env).catch(() => console.warn('plan_assignment_runner_failed')))
}

function wakeRevokes(c: Context<AppEnv>) {
  c.executionCtx.waitUntil(runPlanRevokes(c.env).catch(() => console.warn('plan_revoke_runner_failed')))
}

async function capturedJson(c: Context<AppEnv>, action: Parameters<typeof executeWebAction>[1], input: unknown, status: 200 | 201 = 200) {
  let body: unknown
  await executeWebAction(c, action, input, async () => {}, value => { body = value })
  return c.json(body, status)
}

adminPhase3Routes.get('/plan-definitions/:id/assignment-versions', async c =>
  c.json(await executeWebAction(c, readPlanAssignmentVersions, { planId: c.req.param('id') })))
adminPhase3Routes.post('/plan-assignments/preview', async c =>
  c.json(await executeWebAction(c, previewPlanAssignment, await readJson(c, assignmentPreview, 400))))
adminPhase3Routes.post('/plan-assignments', async c => {
  const result = await executeWebAction(c, createPlanAssignment, await readJson(c, assignmentSubmit, 400))
  wakeAssignments(c)
  return c.json({ jobId: result.jobId, state: result.state }, result.replayed === true ? 200 : 202)
})
adminPhase3Routes.get('/plan-assignments/:id', async c => {
  const actor = c.get('principal').id
  const { limit, cursor } = parsePage(assignmentPage, c.req.query())
  await limitPlanRequest(c.env.DB, 'plan_assignment_query', actor, 60)
  const result = await executeWebAction(c, readPlanAssignment, { jobId: c.req.param('id'), limit, cursor })
  if (result.state === 'queued' || result.state === 'running') wakeAssignments(c)
  return c.json(result)
})
adminPhase3Routes.post('/plan-assignments/:id/cancel', async c => {
  const result = await executeWebAction(c, cancelPlanAssignment, { jobId: c.req.param('id') })
  wakeAssignments(c)
  return c.json(result)
})

adminPhase3Routes.get('/plan-definitions', async c =>
  c.json(await executeWebAction(c, listPlanDefinitions, parsePage(definitionFilters, c.req.query()))))
adminPhase3Routes.post('/plan-definitions', async c =>
  c.json(await executeWebAction(c, createPlanDefinition, { ...await readJson(c, createInput), key: crypto.randomUUID() }), 201))
adminPhase3Routes.delete('/plan-definitions/:id', async c => {
  const { version } = await readJson(c, versionInput)
  await executeWebAction(c, archivePlanDefinition, { planId: c.req.param('id'), version })
  return c.body(null, 204)
})
adminPhase3Routes.delete('/plan-definitions/:id/permanent', async c => {
  const { version } = await readJson(c, versionInput)
  await executeWebAction(c, deletePlanDefinitionPermanent, { planId: c.req.param('id'), version })
  return c.body(null, 204)
})
adminPhase3Routes.get('/plan-definitions/:id', async c =>
  c.json(await executeWebAction(c, readPlanDefinition, { planId: c.req.param('id') })))
adminPhase3Routes.patch('/plan-definitions/:id', async c =>
  c.json(await executeWebAction(c, updatePlanDefinition, { planId: c.req.param('id'), ...await readJson(c, editInput) })))
adminPhase3Routes.post('/plan-definitions/:id/duplicate', async c =>
  c.json(await executeWebAction(c, duplicatePlanDefinition, { planId: c.req.param('id'), key: crypto.randomUUID() }), 201))
adminPhase3Routes.get('/plan-definitions/:id/users', async c => {
  const page = parsePage(instanceFilters, c.req.query())
  return c.json(await executeWebAction(c, listPlanDefinitionUsers, { planId: c.req.param('id'), ...page }))
})
adminPhase3Routes.get('/plan-definitions/:id/preview', async c =>
  capturedJson(c, previewPlanDefinition, { planId: c.req.param('id') }))
adminPhase3Routes.get('/plan-definitions/:id/nodes', async c =>
  c.json(await executeWebAction(c, listPlanNodesAction, { planId: c.req.param('id') })))
adminPhase3Routes.put('/plan-definitions/:id/nodes', async c =>
  c.json(await executeWebAction(c, updatePlanNodesAction, {
    planId: c.req.param('id'),
    ...await readJson(c, z.object({
      includedNodeIds: z.array(z.string()).max(200).optional(),
      excludedNodeIds: z.array(z.string()).max(200).optional(),
      clearedNodeIds: z.array(z.string()).max(200).optional(),
    })),
  })))
adminPhase3Routes.get('/plan-definitions/:id/node-candidates', async c => {
  const query = c.req.query()
  const region = query.region === undefined ? undefined : regionLabelSchema.parse(query.region)
  return c.json(await executeWebAction(c, listPlanNodeCandidatesAction, {
    planId: c.req.param('id'), region, sourceId: query.sourceId, search: query.search,
  }))
})
adminPhase3Routes.put('/plan-definitions/:id/source-rules', async c =>
  c.json(await executeWebAction(c, updatePlanSourceRulesAction, {
    planId: c.req.param('id'),
    ...await readJson(c, z.object({ rules: z.array(planSourceRuleInputSchema).max(64) })),
  })))
adminPhase3Routes.put('/plan-definitions/:id/outbound-rename', async c =>
  c.json(await executeWebAction(c, updatePlanOutboundRenameAction, {
    planId: c.req.param('id'),
    ...await readJson(c, z.object({ rename: renameRuleSchema.nullable() })),
  })))
adminPhase3Routes.get('/users/:id/plans', async c => {
  const page = parsePage(instanceFilters, c.req.query())
  return c.json(await executeWebAction(c, listUserPlans, { userId: c.req.param('id'), ...page }))
})
function requestRegion(c: Context<AppEnv>) {
  const country = c.req.raw.cf?.country
  return typeof country === 'string' ? country : undefined
}

async function grantResponse(c: Context<AppEnv>, run: () => Promise<Response>) {
  try {
    return await run()
  } catch (error) {
    if (!(error instanceof DistributionFailure)) throw error
    return c.json({ ...error.result(), error: { code: error.reasonCode, message: error.message } }, 409)
  }
}

const grantInput = z.object({
  userId: id,
  durationMode: z.enum(['inherit', 'permanent', 'custom']).default('inherit'),
  planId: id, regionPreference: regionPreferenceInput,
  durationSeconds: z.number().int().positive().optional(), expiresAt: z.number().int().optional(),
  startsAt: z.number().int().optional(), remark: z.string().max(2000).nullable().optional(),
  idempotencyKey: z.uuid().optional(),
})

async function assignFromWeb(c: Context<AppEnv>, userId: string, assignment: z.infer<typeof assignmentInput>, legacy: boolean) {
  let result: { instance: UserPlanRow; token: string | null; replayed: boolean } | undefined
  await executeWebAction(c, assignUserPlan, {
    userId: userId.slice(0, 512), key: assignment.idempotencyKey ?? crypto.randomUUID(), assignment,
  }, undefined, value => { result = value as typeof result }, undefined, { nearRegion: requestRegion(c) })
  if (!result) throw new Error('Missing assignment result')
  const grant = await readGrantResult(c.env.DB, result.instance.id)
  const body = legacy ? { instance: result.instance, token: result.token, replayed: result.replayed, ...(grant.region !== null && grant) } : grant
  return c.json(body, result.replayed ? 200 : 201)
}

adminPhase3Routes.get('/distribution/overview', async c => {
  const [overview, remoteSources] = await Promise.all([
    distributionOverview(c.env.DB),
    readOverviewRemoteSources(c.env).catch(() => null),
  ])
  return c.json({ ...overview, remoteSources })
})
adminPhase3Routes.get('/distribution/exceptions', async c => c.json(await distributionExceptions(c.env.DB)))
adminPhase3Routes.post('/distribution/grant', c => grantResponse(c, async () => {
  const { userId, ...input } = await readJson(c, grantInput)
  const parsed = assignmentInput.safeParse(input)
  if (!parsed.success) throw apiError(400, 'INVALID_INPUT', '请检查套餐发放参数')
  return assignFromWeb(c, userId, parsed.data, false)
}))
adminPhase3Routes.post('/users/:id/plans', c => grantResponse(c, async () =>
  assignFromWeb(c, c.req.param('id'), await readJson(c, assignmentInput), true)))
const batchPage = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(512).optional(),
})
const batchRevokeInput = z.strictObject({ instanceIds: z.array(id).min(1).max(100) })
adminPhase3Routes.post('/user-plans/batch-revoke', async c => {
  const body = await readJson(c, batchRevokeInput, 400)
  const result = await executeWebAction(c, revokeUserPlansBatch, body)
  wakeRevokes(c)
  return c.json({ taskId: result.taskId, state: 'queued', count: result.count }, 202)
})
adminPhase3Routes.get('/user-plans/batch-revoke/:taskId', async c => {
  const page = parsePage(batchPage, c.req.query())
  const result = await executeWebAction(c, readUserPlansBatchRevoke, { taskId: c.req.param('taskId'), ...page })
  if (result.state === 'queued' || result.state === 'running') wakeRevokes(c)
  return c.json(result)
})
adminPhase3Routes.post('/user-plans/batch-revoke/:taskId/cancel', async c => {
  const result = await executeWebAction(c, cancelUserPlansBatchRevoke, { taskId: c.req.param('taskId') })
  wakeRevokes(c)
  return c.json(result)
})
const instance = '/user-plans/:id'
adminPhase3Routes.patch(instance, async c =>
  c.json(await executeWebAction(c, updateUserPlan, { id: c.req.param('id'), ...await readJson(c, instanceEditInput) })))
adminPhase3Routes.post(`${instance}/renew`, c => grantResponse(c, async () => {
  const id = c.req.param('id')
  const result = await executeWebAction(c, renewUserPlan, { id, ...await readJson(c, instanceRenewInput) })
  const grant = await readGrantResult(c.env.DB, id)
  return c.json(grant.region === null ? result : { ...result, ...grant, message: grant.status === 'active' ? '套餐已续期' : grant.message })
}))
adminPhase3Routes.post(`${instance}/pause`, async c =>
  c.json(await executeWebAction(c, pauseUserPlan, { id: c.req.param('id') })))
adminPhase3Routes.post(`${instance}/resume`, async c =>
  c.json(await executeWebAction(c, resumeUserPlan, { id: c.req.param('id') })))
adminPhase3Routes.delete(instance, async c => {
  await executeWebAction(c, revokeUserPlan, { id: c.req.param('id') })
  return c.body(null, 204)
})
adminPhase3Routes.post(`${instance}/reset-token`, async c => capturedJson(c, resetUserPlanToken, { instanceId: c.req.param('id') }))
adminPhase3Routes.post(`${instance}/subscription-link`, async c => capturedJson(c, copyUserPlanSubscriptionLink, { instanceId: c.req.param('id') }))
adminPhase3Routes.post('/users/:id/reset-aggregate-token', async c => capturedJson(c, resetAggregateSubscriptionToken, { userId: c.req.param('id') }))
adminPhase3Routes.post('/users/:id/aggregate-subscription-link', async c => capturedJson(c, copyAggregateSubscriptionLink, { userId: c.req.param('id') }))
adminPhase3Routes.get('/redeem-codes', async c => {
  const page = parsePage(redeemCodeFilters, c.req.query())
  return c.json(await executeWebAction(c, listRedeemCodesAction, page))
})
adminPhase3Routes.post('/redeem-codes', async c =>
  capturedJson(c, createRedeemCodes, { ...await readJson(c, generateRedeemInput), key: crypto.randomUUID() }, 201))
adminPhase3Routes.post('/redeem-code-batches/:id/disable', async c => {
  if (c.req.raw.body !== null) await readJson(c, z.strictObject({}))
  await executeWebAction(c, disableRedeemCodeBatch, { batchId: c.req.param('id') })
  return c.body(null, 204)
})
adminPhase3Routes.patch('/redeem-codes/:id', async c =>
  c.json(await executeWebAction(c, updateRedeemCodeAction, { codeId: c.req.param('id'), ...await readJson(c, updateRedeemInput) })))
adminPhase3Routes.delete('/redeem-codes/:id', async c => {
  const result = await executeWebAction(c, deleteRedeemCode, { codeId: c.req.param('id') })
  return result.archived === true ? c.json(result) : c.body(null, 204)
})
adminPhase3Routes.post('/traffic-grants/:id/revoke', async c => {
  const body = await readJson(c, z.strictObject({ reason: z.string().trim().min(1).max(2000), idempotencyKey: z.uuid() }))
  return c.json(await executeWebAction(c, revokeTrafficGrantAction, { grantId: c.req.param('id'), reason: body.reason, key: body.idempotencyKey }))
})
adminPhase3Routes.get('/redeem-codes/:id/redemptions', async c => {
  const page = parsePage(redeemPurposeFilters, c.req.query())
  return c.json(await executeWebAction(c, listRedeemCodeRedemptions, { codeId: c.req.param('id'), ...page }))
})
// N06: consuming a one-time sensitive delivery is a state-changing POST, so
// no GET method, prefetch or same-site navigation can trigger it.
adminPhase3Routes.post('/plan-deliveries/:id', async c =>
  c.json(await consumeSensitiveDelivery(c.env.DB, c.req.param('id'), c.get('principal').id, c.env.DATA)))

adminPhase3Routes.get(`${instance}/preview`, async c =>
  c.json(await executeWebAction(c, previewUserPlan, { instanceId: c.req.param('id') })))

export const userPhase3Routes = new Hono<AppEnv>()
userPhase3Routes.use('*', requireAuth, async (c, next) => {
  c.header('Cache-Control', 'private, no-store')
  c.header('Referrer-Policy', 'no-referrer')
  await next()
})

const planListQuery = z.object({
  status: z.enum(planFilters).default('all'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).optional(),
  cursor: z.string().min(1).max(64).optional(),
  search: z.string().trim().max(200).optional(),
})

function parsePlanList(query: Record<string, string>): { status: PlanFilter; limit: number; offset: number; search?: string } {
  const parsed = planListQuery.safeParse(query)
  if (!parsed.success) throw apiError(400, 'INVALID_INPUT', '套餐列表参数无效')
  const { offset } = readPlanPage(parsed.data)
  return { status: parsed.data.status, limit: parsed.data.limit, offset, search: parsed.data.search || undefined }
}

const membershipInput = z.strictObject({ idempotencyKey: z.uuid() })
const inviteInput = membershipInput.extend({ memberUserId: id })
const ownerRemoveInput = z.strictObject({ idempotencyKey: z.uuid().optional() })
const adminRemoveInput = ownerRemoveInput.extend({ reason: z.string().trim().min(1).max(2000) })

async function membershipChange(c: Context<AppEnv>, key?: string) {
  const actor = c.get('principal').id
  await limitPlanRequest(c.env.DB, 'plan_membership_change', actor, 10)
  return { actor, key: key ?? crypto.randomUUID(), requestId: crypto.randomUUID() }
}

adminPhase3Routes.get('/user-plans/:instanceId/members', async c =>
  c.json(await executeWebAction(c, listUserPlanMembers, { instanceId: c.req.param('instanceId') })))
adminPhase3Routes.delete('/user-plans/:instanceId/members/:membershipId', async c => {
  const body = await readJson(c, adminRemoveInput, 400)
  return c.json(await executeWebAction(c, removeUserPlanMember, {
    instanceId: c.req.param('instanceId'), membershipId: c.req.param('membershipId'),
    reason: body.reason, key: body.idempotencyKey ?? crypto.randomUUID(),
  }))
})
userPhase3Routes.get('/plans/:instanceId/members', async c =>
  c.json(await listMembers(c.env.DB, c.req.param('instanceId'), c.get('principal').id)))
userPhase3Routes.post('/plans/:instanceId/members', async c => {
  const body = await readJson(c, inviteInput, 400)
  const { result, replayed } = await inviteMember(c.env.DB, c.req.param('instanceId'), body.memberUserId,
    await membershipChange(c, body.idempotencyKey))
  return c.json(result, replayed ? 200 : 201)
})
userPhase3Routes.delete('/plans/:instanceId/members/:membershipId', async c => {
  const body = c.req.raw.body === null ? {} : await readJson(c, ownerRemoveInput, 400)
  return c.json(await changeMembership(c.env, c.req.param('membershipId'), 'remove',
    await membershipChange(c, body.idempotencyKey), c.req.param('instanceId')))
})
userPhase3Routes.get('/shared-plans', async c => c.json(await listSharedPlans(c.env.DB, c.get('principal').id)))
for (const action of ['accept', 'decline', 'leave'] as const) {
  userPhase3Routes.post(`/shared-plans/:membershipId/${action}`, async c => {
    const body = await readJson(c, membershipInput, 400)
    return c.json(await changeMembership(c.env, c.req.param('membershipId'), action,
      await membershipChange(c, body.idempotencyKey)))
  })
}
userPhase3Routes.post('/shared-plans/:membershipId/subscription-link', async c => {
  await membershipChange(c)
  return c.json(await memberLink(c.env, c.req.param('membershipId'), c.get('principal').id))
})
userPhase3Routes.get('/shared-plans/:membershipId/nodes', async c =>
  c.json(await memberNodes(c.env.DB, c.req.param('membershipId'), c.get('principal').id)))

userPhase3Routes.get('/distribution', async c => c.json(await distribution(c.env.DB, c.get('principal').id)))
userPhase3Routes.post('/distribution/:instanceId/region', changeRegion)
const regionPreference = z.string().trim().max(64).optional()

userPhase3Routes.get('/overview', async c =>
  c.json(await readOverview(c.env, c.get('principal').id)))

userPhase3Routes.get('/plans', async c => {
  const user = await readPlanUser(c.env.DB, c.get('principal').id)
  if (!planUserEnabled(user)) throw subscriptionNotFound()
  const page = parsePlanList(c.req.query())
  const now = Date.now()
  const [{ rows, nextCursor }, summary] = await Promise.all([
    listMyPlans(c.env.DB, user.id, page, now),
    readPlanSummary(c.env.DB, user.id, now),
  ])
  return c.json({ items: rows.map(row => planListItem(row, now)), nextCursor, summary, serverTime: new Date(now).toISOString() })
})

userPhase3Routes.get('/plans/:instanceId', async c => {
  const user = await readPlanUser(c.env.DB, c.get('principal').id)
  if (!planUserEnabled(user)) throw subscriptionNotFound()
  const now = Date.now()
  const plan = await readMyPlanDetail(c.env.DB, user.id, c.req.param('instanceId'), now)
  const traffic = await readTrafficLedgers(c.env.DB, user.id, [{ id: plan.instanceId, effective: plan.status === 'active' }])
  return c.json({ plan: { ...plan, ...traffic.get(plan.instanceId) } })
})

userPhase3Routes.post('/plans/:instanceId/activate', async c => {
  const { idempotencyKey, regionPreference: region } = await readJson(c, z.strictObject({ idempotencyKey: z.uuid(), regionPreference }))
  try {
    return c.json(await activateInstance(c.env.DB, c.get('principal').id, c.req.param('instanceId'), idempotencyKey, { regionPreference: region || undefined, nearRegion: requestRegion(c) }))
  } catch (error) {
    if (!(error instanceof DistributionFailure)) throw error
    return c.json({ ...error.result(), error: { code: error.reasonCode, message: error.message } }, 409)
  }
})

userPhase3Routes.get('/subscriptions', async c => {
  const accountView = c.req.query('view') === 'account'
  const page = accountView ? { limit: -1, offset: 0 } : parsePage(instanceFilters, c.req.query())
  const user = await readPlanUser(c.env.DB, c.get('principal').id)
  if (!planUserEnabled(user)) throw subscriptionNotFound()
  const now = Date.now()
  const [instances, { nodes, nodeCounts, effectivePlans }, summary, origin, tokens, siteName] = await Promise.all([
    listInstances(c.env.DB, { userId: user.id }, page, now),
    resolveForApi(c.env.DB, user, null, now, accountView), readPlanSummary(c.env.DB, user.id, now),
    new DomainService(c.env.DB).getOrigin('subscription'), listActiveTokens(c.env.DB, user.id),
    readSiteName(c.env.DB),
  ])
  const links = new Map(tokens.map(token => [token.user_plan_id, token.token_ciphertext !== null]))
  const masked = origin ? `${origin}/s/••••••••` : null
  const aggregateGated = await hasOnlyActivationGatedPlans(c.env.DB, user.id)
  const aggregateMasked = aggregateGated ? null : masked
  const packages = instances.filter(row => row.status !== 'revoked')
  const [ledgers, providerUsage] = await Promise.all([
    readTrafficLedgers(c.env.DB, user.id,
      packages.map(row => ({ id: row.id, effective: instanceDisplayStatus(row, now) === 'active' }))),
    readSubscriptionProviderUsage(c.env.DB, user.id, packages.map(row => row.id)),
  ])
  return c.json({
    plans: summary,
    aggregate: {
      // 聚合订阅展示名 = 品牌名.用户名；单个订阅展示名 = 套餐名称.用户名。
      name: subscriptionDisplayName(siteName, user.username),
      subscriptionUrl: aggregateMasked,
      ...(accountView ? { activationRequired: aggregateGated, domainConfigured: origin !== null, activeCount: effectivePlans.length } : {}),
      issued: !aggregateGated && links.has(null),
      copyable: !aggregateGated && (links.get(null) ?? true),
      nodeCount: nodes.length,
      hasAvailableNodes: nodes.length > 0,
    },
    packages: packages.map(row => ({
      instanceId: row.id,
      planId: row.plan_id,
      name: subscriptionDisplayName(row.name, user.username),
      status: instanceDisplayStatus(row, now),
      startsAt: row.starts_at,
      expiresAt: row.expires_at,
      ...activationView(row, now),
      ...ledgers.get(row.id),
      subscriptionUrl: row.deadline_at != null && row.activated_at == null ? null : masked,
      issued: (row.deadline_at == null || row.activated_at != null) && links.has(row.id),
      copyable: (row.deadline_at == null || row.activated_at != null) && (links.get(row.id) ?? true),
      nodeCount: nodeCounts.get(row.id) ?? 0,
      providerUsage: providerUsage.get(row.id),
    })),
  })
})
const redeemPreviewBody = z.strictObject({ code: z.string().min(1).max(100), targetInstanceId: id.optional() })
const redeemBody = redeemPreviewBody.extend({
  idempotencyKey: z.uuid().optional(),
  userId: z.string().min(1).max(100).optional(),
  regionPreference: regionPreferenceInput,
})

function idempotencyKey(header: string | undefined, body: string | undefined) {
  const trimmed = header?.trim()
  if (trimmed && body && trimmed !== body) throw apiError(409, 'CONFLICT', '幂等键不一致')
  const key = body ?? trimmed
  if (!key || !z.uuid().safeParse(key).success) throw apiError(400, 'INVALID_INPUT', '缺少有效幂等键')
  return key
}

async function redeemPayload(c: Context<AppEnv>, grant: RedeemedGrant) {
  const user = await readPlanUser(c.env.DB, c.get('principal').id)
  const nodeCount = planUserEnabled(user)
    ? (await resolveForApi(c.env.DB, user, grant.instance.id, Date.now())).nodeCounts.get(grant.instance.id) ?? 0
    : 0
  return instanceView(grant, nodeCount)
}

async function redeemHandler(c: Context<AppEnv>) {
  const body = await readJson(c, redeemBody, 422, { includeValidationDetails: false })
  const principal = c.get('principal')
  if (body.userId && body.userId !== principal.id) throw apiError(403, 'FORBIDDEN', '无权为其他用户兑换')
  const grant = await redeemForUser(c.env, principal.id, body.code, idempotencyKey(c.req.header('Idempotency-Key'), body.idempotencyKey),
    c.req.header('cf-connecting-ip'), principal.sessionVersion, undefined, body.targetInstanceId, body.regionPreference || undefined, requestRegion(c))
  if (!grant.replayed) recordActivity(c, { type: 'user_plan.redeemed', subjectUserId: principal.id,
    actorId: principal.id, actorType: principal.role, resourceType: 'user_plan', resourceId: grant.instance.id,
    details: { planName: grant.planName, expiresAt: grant.instance.expires_at } })
  const distribution = grant.purpose === 'traffic' ? null : await readGrantResult(c.env.DB, grant.instance.id)
  return c.json({ ...await redeemPayload(c, grant), ...distribution, ...(distribution?.status === 'active' && {
    message: grant.purpose === 'renew' ? '套餐已续期' : grant.instance.deadline_at == null ? '兑换成功' : '兑换成功，请在期限内激活',
  }) }, grant.replayed ? 200 : 201)
}

// `/plans/redeem` is the Phase 6 alias of the Phase 4 `/redeem`. Both call the
// same redemption service; neither can consume a code the other would not.
userPhase3Routes.post('/redeem', c => grantResponse(c, () => redeemHandler(c)))
userPhase3Routes.post('/plans/redeem', c => grantResponse(c, () => redeemHandler(c)))
userPhase3Routes.post('/plans/redeem/preview', async c => {
  const body = await readJson(c, redeemPreviewBody)
  const principal = c.get('principal')
  return c.json(await previewPlanRedeem(c.env, principal.id, body.code,
    c.req.header('cf-connecting-ip'), principal.sessionVersion, body.targetInstanceId))
})

// User notification mail preferences (plan §3): the page only lists
// admin-allowed items and keeps the user's stored choice for closed items.
const mailOptOutBody = z.strictObject({
  optOut: z.array(z.enum(userMailItemOptions.map(option => option.value) as [string, ...string[]])).max(userMailItemOptions.length),
})

userPhase3Routes.get('/mail-preferences', async c =>
  c.json(await readUserMailView(c.env.DB, c.get('principal').id)))

userPhase3Routes.put('/mail-preferences', async c => {
  const body = await readJson(c, mailOptOutBody)
  try {
    await saveUserMailOptOut(c.env.DB, c.get('principal').id, body.optOut)
  } catch (error) {
    if (error instanceof Error && error.message === 'UNKNOWN_MAIL_ITEM') {
      throw apiError(400, 'VALIDATION_FAILED', '通知项不在管理员允许的清单内')
    }
    throw error
  }
  return c.json(await readUserMailView(c.env.DB, c.get('principal').id))
})

userPhase3Routes.post('/subscriptions/copy', async c => {
  const { instanceId } = await readJson(c, z.strictObject({ instanceId: id.nullable().default(null) }))
  const userId = c.get('principal').id
  const { raw } = await changeToken(c.env, userId, instanceId, userId, 'copy')
  const subscriptionUrl = await new DomainService(c.env.DB).buildUnifiedSubscriptionUrl(raw)
  return c.json({ subscriptionUrl })
})
