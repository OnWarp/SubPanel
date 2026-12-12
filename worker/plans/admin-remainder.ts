import { z } from 'zod'
import { defineAdminAction, type ActionContext } from '../admin/actions/registry.js'
import { auditStatement } from '../admin/audit.js'
import { apiError, ApiError } from '../platform/api-error.js'
import { encryptText, readCryptoMaterial } from '../platform/crypto.js'
import { subscriptionNotFound } from '../delivery/user-access.js'
import { DomainService } from '../domains/domain-service.js'
import { isModuleReady, CATALOG_D1_READY_KEY } from '../db/module-switch.js'
import {
  bindingInput, bindingView, changesView, mutateBinding, planBinding, readBindingRevision, readBindings, replaceInput,
} from '../delivery/bindings.js'
import {
  listAdminSubscriptions, readAdminSubscriptionFetchStats, readAdminSubscriptionPreview, readAdminSubscriptionSummary,
} from '../delivery/admin-subscription.js'
import {
  createEntitlementTemplate, getEntitlementTemplate, listEntitlementTemplates, listEntitlementVersions,
  templateInputSchema, templatePatchSchema, templateStatusSchema, updateEntitlementTemplate,
} from '../delivery/entitlement-templates.js'
import { accountAvailable, bindingConflict, readUserAccess, requireUnifiedSubscription } from '../delivery/user-access.js'
import { limitPlanRequest } from './redeem-limits.js'
import { createInput, instanceFilters, pagination } from './admin-input.js'
import { planDefinitionResult } from './admin-result.js'
import { readAdminInstancePreview, readAdminUserPlans } from './admin-queries.js'
import {
  activeGrant, activePlanGuard, approvalAddress, isPendingClaim, maskSubscriptionUrl, planAudit,
  requestDigest, requireGlobalScope, requireUserScope, rethrowPlanError, runIdempotent,
} from './admin-runtime.js'
import {
  assignmentPage, assignmentSubmit, cancelAssignment, readAssignment, submitAssignment,
} from './assignments.js'
import {
  batchRevokeGuards, cancelBatchRevoke, freezeRevokeTargets, queueBatchRevoke, readBatchRevoke, type RevokeTarget,
} from './batch-revoke.js'
import { changeMembership, listMembers } from './memberships.js'
import { planDefinitions } from './repository.js'
import {
  archiveRedeemCode, countCodeRedemptions, countRedeemCodes, disableRedeemBatch, generateRedeemCodes, generateRedeemInput,
  listCodeRedemptions, listRedeemCodes, redeemPurposes, updateRedeemCode, updateRedeemInput,
} from './redeem.js'
import { readPlanUser } from './entitlements.js'
import {
  changeToken, conflict, createDefinition, definitionDetail, duplicateDefinition, hardDeleteDefinition, planBatchAborted, readOwnedInstance,
} from './service.js'
import { revokeTrafficGrant } from './traffic-grants.js'
import { pageMeta } from '../../shared/pagination.js'

const id = z.string().min(1).max(512)
const key = z.uuid()
const loose = z.looseObject({})
const planResult = z.strictObject({ plan: planDefinitionResult })
const templateResult = z.looseObject({ template: z.looseObject({ id: z.string() }) })

function withoutKey<T extends { key: string }>({ key: _key, ...params }: T) {
  return params
}

function absentSubscription(grantId: string): never {
  rethrowPlanError(subscriptionNotFound(), grantId)
}

async function savedPlan(db: D1Database, claim: { pending: true; planId?: string }) {
  if (!claim.planId) throw conflict()
  return { plan: await definitionDetail(db, claim.planId) }
}

async function savedTemplate(db: D1Database, claim: { pending: true; planId?: string }) {
  if (!claim.planId) throw conflict()
  return { template: await getEntitlementTemplate(db, claim.planId) }
}

const createPlanInput = createInput.extend({ key })
export const createPlanDefinition = defineAdminAction({
  id: 'plan_definitions_create',
  title: '创建套餐定义',
  description: '创建套餐定义。重复提交必须使用相同的重试键和相同参数',
  permission: 'plan_definitions.create',
  risk: 'write',
  retry: 'idempotency_key',
  input: createPlanInput,
  output: planResult,
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    try {
      return await runIdempotent(context, 'plan_definitions_create', input.key, withoutKey(input), planResult, async (insert) => {
        const plan = await createDefinition(context.env.DB, withoutKey(input), context.principal.id, context.recordActivity, {
          auditDetail: planAudit(context),
          statements: planId => [...activePlanGuard(context), ...insert({ pending: true, planId })],
        })
        return { plan }
      }, claim => savedPlan(context.env.DB, claim))
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const duplicatePlanDefinition = defineAdminAction({
  id: 'plan_definitions_duplicate',
  title: '复制套餐定义',
  description: '复制套餐定义及其节点组。重复提交必须使用相同的重试键和相同参数',
  permission: 'plan_definitions.duplicate',
  risk: 'write',
  retry: 'idempotency_key',
  input: z.strictObject({ planId: id, key }),
  output: planResult,
  async handler(context, { planId, key: requestKey }) {
    requireGlobalScope(context.userScope)
    try {
      return await runIdempotent(context, 'plan_definitions_duplicate', requestKey, { planId }, planResult, async (insert) => {
        const plan = await duplicateDefinition(context.env.DB, planId, context.principal.id, context.recordActivity, {
          auditDetail: planAudit(context),
          statements: copyId => [...activePlanGuard(context), ...insert({ pending: true, planId: copyId })],
        })
        return { plan }
      }, claim => savedPlan(context.env.DB, claim))
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

const deleteResult = z.strictObject({
  state: z.enum(['approval_required', 'deleted']),
  planId: z.string(),
  approvalId: z.string().optional(),
  approvalUrl: z.string().optional(),
  expiresAt: z.number().int().optional(),
  version: z.number().int().optional(),
})

export const deletePlanDefinitionPermanent = defineAdminAction({
  id: 'plan_definitions_delete_permanent',
  title: '永久删除套餐定义',
  description: '永久删除未被使用的套餐定义。委托先返回预览和审批地址，管理员在面板确认后再次提交',
  permission: 'plan_definitions.delete',
  risk: 'high',
  retry: 'approval',
  input: z.strictObject({ planId: id, version: z.number().int().positive().optional(), approvalId: z.uuid().optional() }),
  output: deleteResult,
  async handler(context, { planId, version, approvalId }) {
    requireGlobalScope(context.userScope)
    const plan = await planDefinitions.get(context.env.DB, planId)
    if (!plan) absentSubscription(context.grantId)
    if (version !== undefined && plan.version !== version) rethrowPlanError(conflict(), context.grantId)
    if (!context.grantId) {
      await hardDeleteDefinition(context.env.DB, planId, plan.version, context.principal.id, { auditDetail: planAudit(context) })
      return { state: 'deleted' as const, planId }
    }
    const db = context.env.DB
    const grant = await activeGrant(db, context.grantId, context.grantRevision)
    const digest = await requestDigest({ planId })
    const now = Date.now()
    if (!approvalId) {
      const approval = crypto.randomUUID()
      const expiresAt = now + 600_000
      await db.prepare(`INSERT INTO mcp_approvals
        (id, grant_id, action_id, target_id, parameter_digest, target_version, grant_revision, expires_at)
        VALUES (?, ?, 'plan_definitions_delete_permanent', ?, ?, ?, ?, ?)`)
        .bind(approval, context.grantId, planId, digest, String(plan.version), grant.revision, expiresAt).run()
      return { state: 'approval_required' as const, planId, approvalId: approval, approvalUrl: approvalAddress(grant.resource, approval), expiresAt, version: plan.version }
    }
    const approval = await db.prepare(`SELECT expires_at, approved_at, consumed_at, target_version, grant_revision
      FROM mcp_approvals WHERE id=? AND grant_id=? AND action_id='plan_definitions_delete_permanent' AND target_id=? AND parameter_digest=?`)
      .bind(approvalId, context.grantId, planId, digest).first<{
        expires_at: number; approved_at: number | null; consumed_at: number | null; target_version: string; grant_revision: number
      }>()
    if (!approval || approval.consumed_at !== null || approval.approved_at === null || approval.expires_at <= now) {
      throw apiError(409, 'APPROVAL_EXPIRED', '请重新预览并在面板确认')
    }
    if (approval.target_version !== String(plan.version) || approval.grant_revision !== grant.revision) {
      throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
    }
    try {
      await hardDeleteDefinition(db, planId, plan.version, context.principal.id, {
        auditDetail: { ...planAudit(context), approvalId },
        statements: [
          ...activePlanGuard(context, now),
          db.prepare(`UPDATE mcp_approvals SET consumed_at=? WHERE id=? AND consumed_at IS NULL AND approved_at IS NOT NULL AND expires_at>?`)
            .bind(now, approvalId, now),
          db.prepare(`INSERT INTO system_settings(key, value, updated_at) SELECT 'plan_write_conflict', NULL, '' WHERE changes()<>1`),
        ],
      })
    } catch (error) {
      if (!planBatchAborted(error) && !(error instanceof ApiError)) throw error
      const current = await db.prepare('SELECT consumed_at, approved_at, expires_at FROM mcp_approvals WHERE id=?')
        .bind(approvalId).first<{ consumed_at: number | null; approved_at: number | null; expires_at: number }>()
      if (!current || current.approved_at === null || current.expires_at <= now) throw apiError(409, 'APPROVAL_EXPIRED', '请重新预览并在面板确认')
      if (error instanceof ApiError && error.code !== 'CONFLICT') throw error
      throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
    }
    return { state: 'deleted' as const, planId, approvalId }
  },
})

const assignmentResult = z.looseObject({ jobId: z.string(), state: z.string(), replayed: z.boolean() })

async function assignmentGrant(context: ActionContext, jobId: string) {
  if (!context.grantId) return
  if (!await context.env.DB.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='mcp_assignment_grants'").first()) return
  const link = await context.env.DB.prepare('SELECT grant_id FROM mcp_assignment_grants WHERE job_id=?')
    .bind(jobId).first<{ grant_id: string }>()
  if (link && link.grant_id !== context.grantId) throw subscriptionNotFound()
}

export const createPlanAssignment = defineAdminAction({
  id: 'plan_assignments_create',
  title: '提交批量套餐分配',
  description: '按套餐快照提交批量分配。同一重试键和相同参数返回原任务，不同参数冲突',
  permission: 'plan_assignments.create',
  risk: 'write',
  retry: 'idempotency_key',
  input: assignmentSubmit,
  output: assignmentResult,
  async handler(context, input) {
    if (context.userScope !== 'all' && input.userIds.some(userId => !context.userScope.includes(userId))) {
      throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
    }
    const { idempotencyKey, ...params } = input
    try {
      return await runIdempotent(context, 'plan_assignments_create', idempotencyKey, params, assignmentResult, async (insert) => {
        const submitted = await submitAssignment(context.env.DB, context.principal.id, input, context.requestId, {
          auditDetail: planAudit(context),
          statements: jobId => [
            ...activePlanGuard(context),
            ...insert({ jobId, state: 'queued', replayed: false }),
            ...(context.grantId ? [context.env.DB.prepare(`INSERT INTO mcp_assignment_grants (job_id, grant_id, grant_revision) VALUES (?, ?, ?)`)
              .bind(jobId, context.grantId, context.grantRevision)] : []),
          ],
        })
        return { ...submitted.job, replayed: submitted.replayed }
      })
    } catch (error) {
      if (context.grantId && error instanceof ApiError && error.code === 'ASSIGNMENT_CONFLICT') {
        throw apiError(409, 'IDEMPOTENCY_CONFLICT', '重试键已用于不同参数')
      }
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const readPlanAssignment = defineAdminAction({
  id: 'plan_assignments_detail',
  title: '查询批量套餐分配',
  description: '读取批量分配任务的状态、计数和明细分页',
  permission: 'plan_assignments.read',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ jobId: id, limit: assignmentPage.shape.limit, cursor: z.string().optional() }),
  output: loose,
  async handler(context, { jobId, limit, cursor }) {
    requireGlobalScope(context.userScope)
    try {
      await assignmentGrant(context, jobId)
      return await readAssignment(context.env.DB, context.principal.id, jobId, limit, cursor)
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const cancelPlanAssignment = defineAdminAction({
  id: 'plan_assignments_cancel',
  title: '取消批量套餐分配',
  description: '取消尚未完成的批量分配项，已成功的项保持不变',
  permission: 'plan_assignments.cancel',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ jobId: id }),
  output: loose,
  async handler(context, { jobId }) {
    requireGlobalScope(context.userScope)
    try {
      await assignmentGrant(context, jobId)
      return await cancelAssignment(context.env.DB, context.principal.id, jobId, context.requestId, context.grantId ? 'mcp' : 'web')
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

const batchResult = z.strictObject({
  state: z.enum(['approval_required', 'queued']),
  count: z.number().int(),
  taskId: z.string().optional(),
  approvalId: z.string().optional(),
  approvalUrl: z.string().optional(),
  expiresAt: z.number().int().optional(),
  sample: z.array(z.strictObject({ id: z.string(), version: z.number().int(), userId: z.string(), status: z.string() })).optional(),
  impact: z.string().optional(),
})
const batchImpact = '撤销实例、订阅凭据和共享成员访问'

async function approvalSnapshot(db: D1Database, approvalId: string) {
  const column = await db.prepare("SELECT 1 FROM pragma_table_info('mcp_approvals') WHERE name='snapshot_json'").first()
  if (!column) return null
  const row = await db.prepare('SELECT snapshot_json FROM mcp_approvals WHERE id=?').bind(approvalId).first<{ snapshot_json: string | null }>()
  return row?.snapshot_json ? JSON.parse(row.snapshot_json) as RevokeTarget[] : null
}

export const revokeUserPlansBatch = defineAdminAction({
  id: 'user_plans_batch_revoke',
  title: '批量撤销套餐实例',
  description: '冻结实例和版本。委托先返回预览与审批地址，管理员在面板确认后登记持久任务',
  permission: 'user_plans.batch_revoke',
  risk: 'high',
  retry: 'approval',
  input: z.strictObject({ instanceIds: z.array(id).min(1).max(100), approvalId: z.uuid().optional() }),
  output: batchResult,
  async handler(context, { instanceIds, approvalId }) {
    const targets = await freezeRevokeTargets(context.env.DB, instanceIds, context.userScope)
    const sample = targets.slice(0, 20)
    if (!context.grantId) {
      try {
        const queued = await queueBatchRevoke(context.env.DB, context.principal.id, targets, {
          auditDetail: planAudit(context),
          statements: [batchRevokeGuards(context.env.DB, targets)],
        })
        return { ...queued, sample, impact: batchImpact }
      } catch (error) {
        if (planBatchAborted(error)) throw conflict()
        throw error
      }
    }
    const db = context.env.DB
    const grant = await activeGrant(db, context.grantId, context.grantRevision)
    const digest = await requestDigest(targets.map(target => target.id))
    const now = Date.now()
    if (!approvalId) {
      const created = crypto.randomUUID()
      const expiresAt = now + 600_000
      await db.prepare(`INSERT INTO mcp_approvals
        (id, grant_id, action_id, target_id, parameter_digest, target_version, grant_revision, expires_at, snapshot_json)
        VALUES (?, ?, 'user_plans_batch_revoke', 'batch-revoke', ?, ?, ?, ?, ?)`)
        .bind(created, context.grantId, digest, String(targets.length), grant.revision, expiresAt, JSON.stringify(targets)).run()
      return {
        state: 'approval_required' as const, count: targets.length, approvalId: created,
        approvalUrl: approvalAddress(grant.resource, created), expiresAt, sample, impact: batchImpact,
      }
    }
    const approval = await db.prepare(`SELECT expires_at, approved_at, consumed_at, parameter_digest, grant_revision, target_version
      FROM mcp_approvals WHERE id=? AND grant_id=? AND action_id='user_plans_batch_revoke'`)
      .bind(approvalId, context.grantId).first<{
        expires_at: number; approved_at: number | null; consumed_at: number | null; parameter_digest: string; grant_revision: number; target_version: string
      }>()
    const snapshot = await approvalSnapshot(db, approvalId)
    if (!approval || approval.parameter_digest !== digest || !snapshot || approval.consumed_at !== null || approval.approved_at === null || approval.expires_at <= now) {
      throw apiError(409, 'APPROVAL_EXPIRED', '请重新预览并在面板确认')
    }
    if (approval.grant_revision !== grant.revision || JSON.stringify(snapshot) !== JSON.stringify(targets)) {
      throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
    }
    try {
      const queued = await queueBatchRevoke(db, context.principal.id, snapshot, {
        grantId: context.grantId,
        auditDetail: { ...planAudit(context), approvalId },
        statements: [
          ...activePlanGuard(context, now),
          batchRevokeGuards(db, snapshot),
          db.prepare(`UPDATE mcp_approvals SET consumed_at=? WHERE id=? AND consumed_at IS NULL AND approved_at IS NOT NULL AND expires_at>?`)
            .bind(now, approvalId, now),
          db.prepare(`INSERT INTO system_settings(key, value, updated_at) SELECT 'plan_write_conflict', NULL, '' WHERE changes()<>1`),
        ],
      })
      return queued
    } catch (error) {
      if (!planBatchAborted(error)) throw error
      throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
    }
  },
})

export const readUserPlansBatchRevoke = defineAdminAction({
  id: 'user_plans_batch_revoke_detail',
  title: '查询批量撤销任务',
  description: '读取批量撤销任务的状态、计数和明细分页',
  permission: 'user_plans.batch_revoke.read',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ taskId: id, limit: z.number().int().min(1).max(100).default(50), cursor: z.string().optional() }),
  output: loose,
  handler: (context, { taskId, limit, cursor }) => readBatchRevoke(context.env.DB, taskId, context.principal.id, context.grantId, limit, cursor ?? '')
    .catch(error => rethrowPlanError(error, context.grantId)),
})

export const cancelUserPlansBatchRevoke = defineAdminAction({
  id: 'user_plans_batch_revoke_cancel',
  title: '取消批量撤销任务',
  description: '取消尚未执行的批量撤销项，已成功的项保持撤销',
  permission: 'user_plans.batch_revoke.cancel',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ taskId: id }),
  output: loose,
  handler: (context, { taskId }) => cancelBatchRevoke(context.env.DB, taskId, context.principal.id, context.requestId, context.grantId ? 'mcp' : 'web', context.grantId)
    .catch(error => rethrowPlanError(error, context.grantId)),
})

const redeemFilters = pagination.extend({
  planId: id.optional(),
  purpose: z.enum(redeemPurposes).optional(),
  status: z.enum(['active', 'disabled', 'expired', 'exhausted']).optional(),
})

export const listRedeemCodesAction = defineAdminAction({
  id: 'redeem_codes_list',
  title: '列出兑换码',
  description: '按套餐、用途和状态分页列出兑换码，返回总数与是否还有更多。输出只含尾号，不含明文兑换码',
  permission: 'redeem_codes.list',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject(redeemFilters.shape),
  output: loose,
  handler: async ({ env, userScope }, page) => {
    requireGlobalScope(userScope)
    const [codes, total] = await Promise.all([listRedeemCodes(env.DB, page), countRedeemCodes(env.DB, page)])
    return { codes, ...pageMeta(page, total, codes.length) }
  },
})

const issuedResult = z.strictObject({
  batchId: z.string(), quantity: z.number().int(), tails: z.array(z.string()), deliveryId: z.string(), deliveryUrl: z.string(),
})

export const createRedeemCodes = defineAdminAction({
  id: 'redeem_codes_create',
  title: '生成兑换码',
  description: '生成兑换码。工具结果只返回批次、数量、尾号和一次性交付地址，明文仅能在面板领取一次',
  permission: 'redeem_codes.create',
  risk: 'write',
  retry: 'idempotency_key',
  input: generateRedeemInput.extend({ key }),
  output: issuedResult,
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    const { key: requestKey, ...params } = input
    const db = context.env.DB
    try {
      return await runIdempotent(context, 'redeem_codes_create', requestKey, params, issuedResult, async (insert) => {
        const deliveryId = crypto.randomUUID()
        const grant = context.grantId ? await activeGrant(db, context.grantId, context.grantRevision) : null
        let redacted: z.infer<typeof issuedResult> | undefined
        const issued = await generateRedeemCodes(context.env, context.principal.id, params, Date.now(), context.requestId, {
          auditDetail: planAudit(context),
          // F08: the MCP delivery payload is stored AES-GCM encrypted, exactly
          // like invite-code deliveries; plaintext codes never land in D1.
          statements: async ({ batchId, codes }) => {
            redacted = {
              batchId, quantity: codes.length, tails: codes.map(code => code.tail), deliveryId,
              deliveryUrl: grant ? approvalAddress(grant.resource, deliveryId, 'delivery') : '',
            }
            if (!context.grantId) return [...activePlanGuard(context)]
            const material = await readCryptoMaterial(context.env.DATA)
            const encrypted = await encryptText(JSON.stringify({ batchId, codes }), material.encryptionKey)
            return [
              ...activePlanGuard(context),
              ...insert(redacted),
              db.prepare(`INSERT INTO mcp_sensitive_deliveries (id, grant_id, action_id, payload, expires_at, created_at)
                VALUES (?, ?, 'redeem_codes_create', ?, ?, ?)`).bind(deliveryId, context.grantId, JSON.stringify({ encrypted }), Date.now() + 600_000, Date.now()),
            ]
          },
        })
        const body = { batchId: issued.batchId, codes: issued.codes }
        context.capture?.(body)
        return redacted ?? { batchId: issued.batchId, quantity: issued.codes.length, tails: issued.codes.map(code => code.tail), deliveryId, deliveryUrl: '' }
      })
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const updateRedeemCodeAction = defineAdminAction({
  id: 'redeem_codes_update',
  title: '更新兑换码',
  description: '更新兑换码启用状态或备注。结果不含明文兑换码',
  permission: 'redeem_codes.update',
  risk: 'write',
  retry: 'safe',
  input: updateRedeemInput.extend({ codeId: id }),
  output: loose,
  async handler(context, { codeId, ...input }) {
    requireGlobalScope(context.userScope)
    try {
      return { code: await updateRedeemCode(context.env.DB, codeId, input, context.principal.id, planAudit(context)) }
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const deleteRedeemCode = defineAdminAction({
  id: 'redeem_codes_delete',
  title: '停用或删除兑换码',
  description: '没有兑换记录时删除兑换码，否则停用并保留记录',
  permission: 'redeem_codes.delete',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ codeId: id }),
  output: loose,
  async handler(context, { codeId }) {
    requireGlobalScope(context.userScope)
    try {
      return await archiveRedeemCode(context.env.DB, codeId, context.principal.id, planAudit(context))
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const listRedeemCodeRedemptions = defineAdminAction({
  id: 'redeem_codes_redemptions_list',
  title: '列出兑换记录',
  description: '分页读取一张兑换码的兑换记录，返回总数与是否还有更多',
  permission: 'redeem_codes.redemptions',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ codeId: id, ...pagination.shape, purpose: z.enum(redeemPurposes).optional() }),
  output: loose,
  async handler(context, { codeId, ...page }) {
    requireGlobalScope(context.userScope)
    try {
      const [redemptions, total] = await Promise.all([
        listCodeRedemptions(context.env.DB, codeId, page),
        countCodeRedemptions(context.env.DB, codeId, page),
      ])
      return { redemptions, ...pageMeta(page, total, redemptions.length) }
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const disableRedeemCodeBatch = defineAdminAction({
  id: 'redeem_code_batches_disable',
  title: '停用兑换码批次',
  description: '停用一整批兑换码，已兑换的权益保持不变',
  permission: 'redeem_code_batches.disable',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ batchId: id }),
  output: z.strictObject({ batchId: z.string(), disabled: z.literal(true) }),
  async handler(context, { batchId }) {
    requireGlobalScope(context.userScope)
    try {
      await disableRedeemBatch(context.env.DB, batchId, context.principal.id, context.requestId, Date.now(), planAudit(context))
      return { batchId, disabled: true as const }
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const revokeTrafficGrantAction = defineAdminAction({
  id: 'traffic_grants_revoke',
  title: '撤销流量加额',
  description: '按重试键撤销一笔流量加额。相同参数返回原结果，不同参数冲突',
  permission: 'traffic_grants.revoke',
  risk: 'write',
  retry: 'idempotency_key',
  input: z.strictObject({ grantId: id, reason: z.string().trim().min(1).max(2000), key }),
  output: loose,
  async handler(context, { grantId, reason, key: requestKey }) {
    requireGlobalScope(context.userScope)
    try {
      return await runIdempotent(context, 'traffic_grants_revoke', requestKey, { grantId, reason }, loose, async (insert) =>
        revokeTrafficGrant(context.env.DB, grantId, context.principal.id, requestKey, reason, Date.now(), {
          auditDetail: planAudit(context),
          statements: [...activePlanGuard(context), ...insert({ pending: true, planId: grantId })],
        }), async () => revokeTrafficGrant(context.env.DB, grantId, context.principal.id, requestKey, reason))
    } catch (error) {
      if (context.grantId && error instanceof ApiError && error.code === 'TRAFFIC_GRANT_CONFLICT') {
        throw apiError(409, 'IDEMPOTENCY_CONFLICT', '重试键已用于不同参数')
      }
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const listUserPlanMembers = defineAdminAction({
  id: 'user_plans_members_list',
  title: '列出套餐成员',
  description: '读取套餐实例的共享成员和成员审计',
  permission: 'user_plans.members',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ instanceId: id }),
  output: loose,
  async handler(context, { instanceId }) {
    const row = await readOwnedInstance(context.env.DB, instanceId)
    if (!row) absentSubscription(context.grantId)
    requireUserScope(context.userScope, row.user_id)
    try {
      return await listMembers(context.env.DB, instanceId, null)
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

const memberResult = loose
export const removeUserPlanMember = defineAdminAction({
  id: 'user_plans_members_delete',
  title: '移除套餐成员',
  description: '管理员移除套餐共享成员。相同重试键和相同原因返回原结果',
  permission: 'user_plans.members.remove',
  risk: 'write',
  retry: 'idempotency_key',
  input: z.strictObject({ instanceId: id, membershipId: id, reason: z.string().trim().min(1).max(2000), key }),
  output: memberResult,
  async handler(context, input) {
    const row = await readOwnedInstance(context.env.DB, input.instanceId)
    if (!row) absentSubscription(context.grantId)
    requireUserScope(context.userScope, row.user_id)
    await limitPlanRequest(context.env.DB, 'plan_membership_change', context.principal.id, 10)
    const params = withoutKey(input)
    try {
      const change = {
        actor: context.principal.id, key: input.key, requestId: context.requestId, auditDetail: planAudit(context),
      }
      return await runIdempotent(context, 'user_plans_members_delete', input.key, params, memberResult, async (insert) =>
        changeMembership(context.env, input.membershipId, 'admin_remove', change, input.instanceId, input.reason, [
          ...activePlanGuard(context),
          ...insert({ pending: true }),
        ]), () => changeMembership(context.env, input.membershipId, 'admin_remove', change, input.instanceId, input.reason))
    } catch (error) {
      if (context.grantId && error instanceof ApiError && error.code === 'MEMBERSHIP_CONFLICT') {
        const existing = await context.env.DB.prepare('SELECT result FROM mcp_idempotency WHERE grant_id=? AND action_id=? AND request_key=?')
          .bind(context.grantId, 'user_plans_members_delete', input.key).first<{ result: string | null }>()
        if (existing?.result && !isPendingClaim(JSON.parse(existing.result))) throw apiError(409, 'IDEMPOTENCY_CONFLICT', '重试键已用于不同参数')
      }
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const previewUserPlan = defineAdminAction({
  id: 'user_plans_preview_list',
  title: '预览套餐实例节点',
  description: '读取套餐实例当前可解析的节点数量和节点摘要，不含订阅正文',
  permission: 'user_plans.preview',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ instanceId: id }),
  output: loose,
  async handler(context, { instanceId }) {
    try {
      const preview = await readAdminInstancePreview(context.env.DB, instanceId)
      requireUserScope(context.userScope, preview.userId)
      const { userId: _userId, ...body } = preview
      return body
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

const linkResult = z.strictObject({
  userId: z.string(), instanceId: z.string().nullable(), mode: z.enum(['copy', 'reset']), rotated: z.boolean(), maskedUrl: z.string().nullable(),
})

async function issueSubscriptionLink(context: ActionContext, userId: string, instanceId: string | null, mode: 'copy' | 'reset') {
  requireUserScope(context.userScope, userId)
  try {
    const { raw } = await changeToken(context.env, userId, instanceId, context.principal.id, mode, undefined, planAudit(context))
    const subscriptionUrl = await new DomainService(context.env.DB).buildUnifiedSubscriptionUrl(raw)
    context.capture?.({ token: raw, subscriptionUrl })
    return { userId, instanceId, mode, rotated: mode === 'reset', maskedUrl: maskSubscriptionUrl(subscriptionUrl) }
  } catch (error) {
    rethrowPlanError(error, context.grantId)
  }
}

export const resetUserPlanToken = defineAdminAction({
  id: 'user_plans_reset_token',
  title: '重置套餐订阅凭据',
  description: '重置套餐实例订阅凭据。工具结果只返回掩码链接，明文仅出现在原网页响应',
  permission: 'user_plans.reset_token',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ instanceId: id }),
  output: linkResult,
  async handler(context, { instanceId }) {
    const row = await readOwnedInstance(context.env.DB, instanceId)
    if (!row) absentSubscription(context.grantId)
    return issueSubscriptionLink(context, row.user_id, row.id, 'reset')
  },
})

export const copyUserPlanSubscriptionLink = defineAdminAction({
  id: 'user_plans_subscription_link',
  title: '复制套餐订阅链接',
  description: '读取或签发套餐实例订阅链接。工具结果只返回掩码链接',
  permission: 'user_plans.subscription_link',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ instanceId: id }),
  output: linkResult,
  async handler(context, { instanceId }) {
    const row = await readOwnedInstance(context.env.DB, instanceId)
    if (!row) absentSubscription(context.grantId)
    return issueSubscriptionLink(context, row.user_id, row.id, 'copy')
  },
})

export const copyAggregateSubscriptionLink = defineAdminAction({
  id: 'users_aggregate_subscription_link',
  title: '复制聚合订阅链接',
  description: '读取或签发用户聚合订阅链接。工具结果只返回掩码链接',
  permission: 'users.aggregate_subscription_link',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ userId: id }),
  output: linkResult,
  handler: (context, { userId }) => issueSubscriptionLink(context, userId, null, 'copy'),
})

export const resetAggregateSubscriptionToken = defineAdminAction({
  id: 'users_reset_aggregate_token',
  title: '重置聚合订阅凭据',
  description: '重置用户聚合订阅凭据。工具结果只返回掩码链接',
  permission: 'users.reset_aggregate_token',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ userId: id }),
  output: linkResult,
  handler: (context, { userId }) => issueSubscriptionLink(context, userId, null, 'reset'),
})

export const listUserPlans = defineAdminAction({
  id: 'users_plans_list',
  title: '列出用户套餐',
  description: '分页读取用户的聚合订阅摘要和套餐实例，返回总数与是否还有更多。链接已掩码',
  permission: 'users.plans',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ userId: id, ...instanceFilters.shape }),
  output: loose,
  async handler(context, { userId, ...page }) {
    requireUserScope(context.userScope, userId)
    try {
      return await readAdminUserPlans(context.env.DB, userId, page)
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const listSubscriptions = defineAdminAction({
  id: 'subscriptions_list',
  title: '列出订阅',
  description: '列出订阅投影。委托结果中的令牌前缀固定掩码，网页保留原前缀',
  permission: 'subscriptions.list',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ page: z.union([z.string(), z.number().int()]).optional(), pageSize: z.union([z.string(), z.number().int()]).optional() }),
  output: loose,
  async handler(context, query) {
    requireGlobalScope(context.userScope)
    try {
      return await listAdminSubscriptions(context.env, query, Boolean(context.grantId))
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

async function scopedSubscription<T>(context: ActionContext, userId: string, read: () => Promise<T>) {
  requireUserScope(context.userScope, userId)
  try {
    return await read()
  } catch (error) {
    rethrowPlanError(error, context.grantId)
  }
}

export const readUserSubscriptionSummary = defineAdminAction({
  id: 'users_subscription_summary_list',
  title: '读取用户订阅摘要',
  description: '读取订阅状态、节点摘要和审计。委托结果中的订阅链接已掩码，网页保留原链接',
  permission: 'users.subscription.summary',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ userId: id }),
  output: loose,
  handler: (context, { userId }) => scopedSubscription(context, userId, () =>
    readAdminSubscriptionSummary(context.env, userId, Boolean(context.grantId))),
})

export const previewUserSubscription = defineAdminAction({
  id: 'users_subscription_preview_list',
  title: '预览用户订阅',
  description: '预览订阅状态、节点数量和诊断，不返回订阅正文',
  permission: 'users.subscription.preview',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ userId: id, client: z.string().default('generic') }),
  output: loose,
  handler: (context, { userId, client }) => scopedSubscription(context, userId, () => readAdminSubscriptionPreview(context.env, userId, client)),
})

export const readUserSubscriptionFetchStats = defineAdminAction({
  id: 'users_subscription_fetch_stats_list',
  title: '读取订阅拉取统计',
  description: '读取用户订阅拉取统计，不含凭据',
  permission: 'users.subscription.fetch_stats',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ userId: id }),
  output: loose,
  handler: (context, { userId }) => scopedSubscription(context, userId, () => readAdminSubscriptionFetchStats(context.env, userId)),
})

export const resetUserSubscriptionToken = defineAdminAction({
  id: 'users_subscription_reset_token',
  title: '重置统一订阅凭据',
  description: '按当前修订号重置统一订阅凭据，只返回新的修订号',
  permission: 'users.subscription.reset_token',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ userId: id, expectedRevision: z.number().int().positive() }),
  output: z.strictObject({ revision: z.number().int() }),
  async handler(context, { userId, expectedRevision }) {
    requireUserScope(context.userScope, userId)
    const access = await readUserAccess(context.env.DB, { userId })
    if (!accountAvailable(access) || access.revision === null) absentSubscription(context.grantId)
    if (access.revision !== expectedRevision) rethrowPlanError(bindingConflict(), context.grantId)
    try {
      await changeToken(context.env, userId, null, context.principal.id, 'reset', expectedRevision, planAudit(context))
      return { revision: expectedRevision + 1 }
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

const templatePage = z.strictObject({ status: templateStatusSchema.optional() })

export const listPlanTemplates = defineAdminAction({
  id: 'plan_templates_list',
  title: '列出权益模板',
  description: '按状态列出权益模板',
  permission: 'plan_templates.list',
  risk: 'read',
  retry: 'safe',
  input: templatePage,
  output: loose,
  handler: async ({ env, userScope }, { status }) => {
    requireGlobalScope(userScope)
    return { templates: await listEntitlementTemplates(env.DB, status) }
  },
})

export const readPlanTemplate = defineAdminAction({
  id: 'plan_templates_detail',
  title: '读取权益模板',
  description: '读取一张权益模板及其当前版本',
  permission: 'plan_templates.detail',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ templateId: id }),
  output: templateResult,
  async handler(context, { templateId }) {
    requireGlobalScope(context.userScope)
    try {
      return { template: await getEntitlementTemplate(context.env.DB, templateId) }
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const listPlanTemplateVersions = defineAdminAction({
  id: 'plan_templates_versions_list',
  title: '列出权益模板版本',
  description: '读取权益模板的版本摘要',
  permission: 'plan_templates.versions',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ templateId: id }),
  output: loose,
  async handler(context, { templateId }) {
    requireGlobalScope(context.userScope)
    try {
      return { versions: await listEntitlementVersions(context.env.DB, templateId) }
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

async function createTemplate(context: ActionContext, input: z.infer<typeof templateInputSchema>, requestKey: string, status: 'enabled' | 'disabled', ownerUserId?: string) {
  if (!await isModuleReady(context.env.DB, CATALOG_D1_READY_KEY)) throw apiError(409, 'CATALOG_STORAGE_NOT_READY', '请先完成目录 D1 迁移')
  return runIdempotent(context, ownerUserId ? 'users_template_bindings_private_template' : status === 'disabled' ? 'plan_templates_copy' : 'plan_templates_create', requestKey, { ...input, ownerUserId: ownerUserId ?? null, status }, templateResult, async (insert) => {
    const template = await createEntitlementTemplate(context.env.DB, input, context.principal.id, status, ownerUserId, {
      auditDetail: planAudit(context),
      statements: templateId => [...activePlanGuard(context), ...insert({ pending: true, planId: templateId })],
    })
    return { template: ownerUserId ? { ...template, scope: 'private', ownerUserId } : template }
  }, async claim => {
    const template = (await savedTemplate(context.env.DB, claim)).template
    return { template: ownerUserId ? { ...template, scope: 'private', ownerUserId } : template }
  })
}

export const createPlanTemplate = defineAdminAction({
  id: 'plan_templates_create',
  title: '创建权益模板',
  description: '创建权益模板。重复提交必须使用相同的重试键和相同参数',
  permission: 'plan_templates.create',
  risk: 'write',
  retry: 'idempotency_key',
  input: templateInputSchema.extend({ key }),
  output: templateResult,
  async handler(context, { key: requestKey, ...input }) {
    requireGlobalScope(context.userScope)
    try {
      return await createTemplate(context, input, requestKey, 'enabled')
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const updatePlanTemplate = defineAdminAction({
  id: 'plan_templates_update',
  title: '更新权益模板',
  description: '按当前修订号更新权益模板',
  permission: 'plan_templates.update',
  risk: 'write',
  retry: 'safe',
  input: templatePatchSchema.extend({ templateId: id }),
  output: templateResult,
  async handler(context, { templateId, ...input }) {
    requireGlobalScope(context.userScope)
    try {
      return { template: await updateEntitlementTemplate(context.env.DB, templateId, input, context.principal.id, planAudit(context)) }
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const copyPlanTemplate = defineAdminAction({
  id: 'plan_templates_copy',
  title: '复制权益模板',
  description: '复制权益模板为停用副本。重复提交必须使用相同的重试键和相同参数',
  permission: 'plan_templates.copy',
  risk: 'write',
  retry: 'idempotency_key',
  input: z.strictObject({ templateId: id, key }),
  output: templateResult,
  async handler(context, { templateId, key: requestKey }) {
    requireGlobalScope(context.userScope)
    try {
      const current = await getEntitlementTemplate(context.env.DB, templateId)
      return await createTemplate(context, {
        name: `${current.name.slice(0, 125)} 副本`,
        description: current.description,
        allowRedemption: current.allowRedemption,
        config: current.currentVersion.config,
      }, requestKey, 'disabled')
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const deletePlanTemplate = defineAdminAction({
  id: 'plan_templates_delete',
  title: '归档权益模板',
  description: '按当前修订号归档权益模板',
  permission: 'plan_templates.delete',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ templateId: id, expectedRevision: z.number().int().positive() }),
  output: templateResult,
  async handler(context, { templateId, expectedRevision }) {
    requireGlobalScope(context.userScope)
    try {
      return { template: await updateEntitlementTemplate(context.env.DB, templateId, { expectedRevision, status: 'archived' }, context.principal.id, planAudit(context)) }
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const listUserTemplateBindings = defineAdminAction({
  id: 'users_template_bindings_list',
  title: '列出用户模板授权',
  description: '读取用户的模板授权和修订号',
  permission: 'users.template_bindings.list',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ userId: id }),
  output: loose,
  async handler(context, { userId }) {
    return scopedSubscription(context, userId, async () => {
      await requireUnifiedSubscription(context.env.DB)
      if (!await readPlanUser(context.env.DB, userId)) throw subscriptionNotFound()
      const [revision, rows] = await Promise.all([readBindingRevision(context.env.DB, userId), readBindings(context.env.DB, userId)])
      return { revision, bindings: rows.map(row => ({
        ...bindingView(row), templateStatus: row.template_status, templateRevision: row.template_revision,
        scope: row.owner_user_id === null ? 'shared' : 'private',
      })) }
    })
  },
})

const bindingOperation = z.union([bindingInput, replaceInput])
const bindingWriteResult = loose

async function writeBinding(context: ActionContext, userId: string, templateId: string, operation: z.infer<typeof bindingOperation>) {
  requireUserScope(context.userScope, userId)
  await requireUnifiedSubscription(context.env.DB)
  const { requestId, ...params } = operation
  try {
    return await runIdempotent(context, operation.mode === 'replace' || operation.mode === 'replaceAll'
      ? 'users_template_bindings_replace' : operation.mode === 'revoke' ? 'users_template_bindings_delete' : 'users_template_bindings_update',
    requestId, { userId, templateId, ...params }, bindingWriteResult, async (insert) => {
      const result = await mutateBinding(context.env, userId, templateId, operation, context.principal.id, Date.now(), changes => [
        ...activePlanGuard(context),
        ...insert({ revision: Math.max(1, operation.expectedRevision) + 1, changes: changesView(changes) }),
        auditStatement(context.env.DB, context.principal.id, `plan.binding.${operation.mode}`, 'user', userId, {
          ...planAudit(context), templateId, requestId,
        }),
      ])
      return { revision: result.revision, changes: changesView(result.changes) }
    })
  } catch (error) {
    rethrowPlanError(error, context.grantId)
  }
}

export const updateUserTemplateBinding = defineAdminAction({
  id: 'users_template_bindings_update',
  title: '更新用户模板授权',
  description: '分配、续期、暂停或恢复用户模板授权。相同请求号和相同参数返回原结果',
  permission: 'users.template_bindings.update',
  risk: 'write',
  retry: 'idempotency_key',
  input: z.strictObject({ userId: id, templateId: id, operation: bindingInput }),
  output: bindingWriteResult,
  handler: (context, { userId, templateId, operation }) => writeBinding(context, userId, templateId, operation),
})

export const deleteUserTemplateBinding = defineAdminAction({
  id: 'users_template_bindings_delete',
  title: '撤销用户模板授权',
  description: '撤销用户的一张模板授权。相同请求号和相同参数返回原结果',
  permission: 'users.template_bindings.delete',
  risk: 'write',
  retry: 'idempotency_key',
  input: z.strictObject({ userId: id, templateId: id, operation: z.strictObject({ mode: z.literal('revoke'), requestId: id, expectedRevision: z.number().int().positive() }) }),
  output: bindingWriteResult,
  handler: (context, { userId, templateId, operation }) => writeBinding(context, userId, templateId, operation),
})

export const replaceUserTemplateBindings = defineAdminAction({
  id: 'users_template_bindings_replace',
  title: '替换用户模板授权',
  description: '替换用户的一张或全部模板授权。相同请求号和相同参数返回原结果',
  permission: 'users.template_bindings.replace',
  risk: 'write',
  retry: 'idempotency_key',
  input: z.strictObject({ userId: id, operation: replaceInput }),
  output: bindingWriteResult,
  handler: (context, { userId, operation }) => writeBinding(context, userId, operation.newTemplateId, operation),
})

export const previewUserTemplateBinding = defineAdminAction({
  id: 'users_template_bindings_preview_list',
  title: '预览用户模板授权',
  description: '预览模板授权变更，不返回订阅正文',
  permission: 'users.template_bindings.preview',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ userId: id, templateId: id, operation: bindingOperation }),
  output: loose,
  async handler(context, { userId, templateId, operation }) {
    return scopedSubscription(context, userId, async () => {
      await requireUnifiedSubscription(context.env.DB)
      const { changes } = await planBinding(context.env.DB, userId, templateId, operation, Date.now())
      return { changes: changesView(changes) }
    })
  },
})

export const createPrivateTemplateBinding = defineAdminAction({
  id: 'users_template_bindings_private_template',
  title: '创建用户专属模板',
  description: '为用户创建不可兑换的专属模板。重复提交必须使用相同的重试键和相同参数',
  permission: 'users.template_bindings.private_template',
  risk: 'write',
  retry: 'idempotency_key',
  input: templateInputSchema.extend({ userId: id, key }),
  output: templateResult,
  async handler(context, { userId, key: requestKey, ...input }) {
    requireUserScope(context.userScope, userId)
    await requireUnifiedSubscription(context.env.DB)
    if (!accountAvailable(await readUserAccess(context.env.DB, { userId }))) absentSubscription(context.grantId)
    try {
      return await createTemplate(context, input, requestKey, 'enabled', userId)
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

