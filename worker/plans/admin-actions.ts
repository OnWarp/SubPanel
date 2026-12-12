import { z } from 'zod'
import { defineAdminAction, type ActionContext } from '../admin/actions/registry.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { definitionFilters, editInput, instanceEditInput, instanceFilters, instanceRenewInput, versionInput } from './admin-input.js'
import { definitionUsersResult, pageMetaResult, planDefinitionResult, planInstanceResult } from './admin-result.js'
import { listDefinitionUsers } from './definition-users.js'
import { assignmentPreview, listAssignmentVersions, previewAssignment } from './assignments.js'
import { assignmentInput } from './assignment-input.js'
import type { UserPlanRow } from './repository.js'
import { previewInput, previewResult, previewSavedDefinition } from './definition-preview.js'
import { assignPlan, countDefinitions, definitionDetail, listDefinitions, mutateInstance, previewDefinitionGroups, requireInBatch, updateDefinition } from './service.js'
import { pageMeta } from '../../shared/pagination.js'

const assignmentResult = z.strictObject({
  assignmentId: z.string(),
  userId: z.string(),
  planId: z.string(),
  startsAt: z.number().int(),
  expiresAt: z.number().int().nullable(),
})

function publicAssignment(row: UserPlanRow): z.infer<typeof assignmentResult> {
  return { assignmentId: row.id, userId: row.user_id, planId: row.plan_id, startsAt: row.starts_at, expiresAt: row.expires_at }
}

function requireActivePlanGrant(
  { env, principal, grantId, grantRevision }: Pick<ActionContext, 'env' | 'principal' | 'grantId' | 'grantRevision'>,
  now = Date.now(),
) {
  return requireInBatch(env.DB, `EXISTS (SELECT 1 FROM mcp_grants WHERE id=? AND revision=?
    AND revoked_at IS NULL AND paused_at IS NULL AND expires_at>?)
    AND EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND enabled=1 AND deleted_at IS NULL AND session_version=?)
    AND EXISTS (SELECT 1 FROM system_settings WHERE key='mcp_enabled' AND value='true')`,
  grantId, grantRevision, now, principal.id, principal.sessionVersion)
}

function planWriteTransaction(context: ActionContext) {
  const { grantId, requestId } = context
  return {
    auditDetail: grantId ? { source: 'mcp', grantId, requestId } : { source: 'web', requestId },
    guard: grantId ? requireActivePlanGrant(context) : undefined,
  }
}

function rethrowPlanError(error: unknown, grantId: string): never {
  if (grantId && error instanceof ApiError) {
    if (error.status === 404) throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
    if (error.code === 'CONFLICT') throw apiError(409, 'VERSION_CONFLICT', '套餐资源或连接已更新')
    if (error.status === 400) throw apiError(400, 'VALIDATION_FAILED', '操作参数无效')
  }
  throw error
}

export const assignUserPlan = defineAdminAction({
  id: 'user_plan_assign',
  title: '为用户分配套餐',
  description: '新增一条套餐权益。有效期默认从分配时间起算，可指定 startsAt。时间戳使用 Unix 毫秒，durationSeconds 使用秒',
  permission: 'user_plans.assign',
  risk: 'write',
  retry: 'idempotency_key',
  input: z.strictObject({ userId: z.string().min(1).max(512), key: z.uuid(), assignment: assignmentInput }),
  output: assignmentResult,
  async handler({ env, principal, grantId, grantRevision, requestId, userScope, recordActivity, capture, webInput }, { userId, key, assignment }) {
    if (userScope !== 'all' && !userScope.includes(userId)) throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
    if (!grantId) {
      const { planId, ...input } = assignment
      const result = await assignPlan(env, typeof webInput === 'string' ? webInput : userId, planId, input, principal.id, undefined, recordActivity,
        { auditDetail: { source: 'web', requestId }, statements: () => [] })
      capture?.(result)
      return publicAssignment(result.instance)
    }
    if (assignment.idempotencyKey !== undefined) throw apiError(400, 'VALIDATION_FAILED', '请使用外层重试键')
    const { planId, ...input } = assignment
    const actionId = 'user_plan_assign'
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([userId, assignment])))
    const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    const { DB: db } = env
    const readResult = async () => {
      const row = await db.prepare(`SELECT request_digest, result FROM mcp_idempotency
        WHERE grant_id=? AND action_id=? AND request_key=?`).bind(grantId, actionId, key)
        .first<{ request_digest: string; result: string }>()
      if (!row) return null
      if (row.request_digest !== fingerprint) throw apiError(409, 'IDEMPOTENCY_CONFLICT', '重试键已用于不同参数')
      return assignmentResult.parse(JSON.parse(row.result))
    }
    const previous = await readResult()
    if (previous) return previous
    const now = Date.now()
    try {
      const created = await assignPlan(env, userId, planId, input, principal.id, now, recordActivity, {
        auditDetail: { source: 'mcp', grantId, requestId },
        statements: (row) => [
          requireActivePlanGrant({ env, principal, grantId, grantRevision }, now),
          db.prepare(`INSERT INTO mcp_idempotency
          (grant_id, action_id, request_key, request_digest, result, expires_at) VALUES (?, ?, ?, ?, ?, ?)`)
          .bind(grantId, actionId, key, fingerprint, JSON.stringify(publicAssignment(row)), now + 86_400_000)],
      })
      return publicAssignment(created.instance)
    } catch (error) {
      const replay = await readResult()
      if (replay) return replay
      if (error instanceof ApiError && error.status === 404) throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
      if (error instanceof ApiError && error.status === 400) throw apiError(400, 'VALIDATION_FAILED', '操作参数无效')
      throw error
    }
  },
})

export const previewPlanDefinitionGroups = defineAdminAction({
  id: 'plan_definitions_preview',
  title: '预览套餐节点组',
  description: '根据节点组 ID 计算节点数量和空组，无配置变更',
  permission: 'plan_definitions.read',
  risk: 'read',
  retry: 'safe',
  input: previewInput,
  output: previewResult,
  async handler({ env, userScope }, { nodeGroupIds }) {
    if (userScope !== 'all') throw apiError(403, 'FORBIDDEN', '操作未获授权')
    return previewDefinitionGroups(env.DB, nodeGroupIds)
  },
})

export const previewPlanDefinition = defineAdminAction({
  id: 'plan_definitions_preview_saved',
  title: '预览已有套餐的节点组',
  description: '读取套餐关联的节点组、节点数量和空组，无配置变更',
  permission: 'plan_definitions.read',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ planId: z.string() }),
  output: previewResult,
  async handler({ env, userScope, grantId, capture }, { planId }) {
    if (userScope !== 'all') throw apiError(403, 'FORBIDDEN', '操作未获授权')
    try {
      const result = await previewSavedDefinition(env.DB, planId)
      if (!grantId) capture?.(result)
      return result
    } catch (error) {
      if (grantId && error instanceof ApiError && error.status === 404) throw apiError(404, 'OBJECT_NOT_FOUND', error.message)
      throw error
    }
  },
})

function requireGlobalScope(userScope: 'all' | readonly string[]) {
  if (userScope !== 'all') throw apiError(403, 'FORBIDDEN', '操作未获授权')
}

export const listPlanDefinitions = defineAdminAction({
  id: 'plan_definitions_list',
  title: '列出套餐定义',
  description: '按状态、搜索词及分页参数读取套餐定义，包含节点组、使用统计及总数',
  permission: 'plan_definitions.list',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject(definitionFilters.shape),
  output: z.strictObject({ plans: z.array(planDefinitionResult), ...pageMetaResult.shape }),
  async handler({ env, userScope }, page) {
    requireGlobalScope(userScope)
    const [plans, total] = await Promise.all([listDefinitions(env.DB, page), countDefinitions(env.DB, page)])
    return { plans, ...pageMeta(page, total, plans.length) }
  },
})

export const readPlanDefinition = defineAdminAction({
  id: 'plan_definitions_detail',
  title: '读取套餐定义',
  description: '按套餐 ID 读取定义、节点组和使用统计',
  permission: 'plan_definitions.detail',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ planId: z.string() }),
  output: z.strictObject({ plan: planDefinitionResult }),
  async handler({ env, grantId, userScope }, { planId }) {
    requireGlobalScope(userScope)
    try {
      return { plan: await definitionDetail(env.DB, planId) }
    } catch (error) {
      rethrowPlanError(error, grantId)
    }
  },
})

export const listPlanDefinitionUsers = defineAdminAction({
  id: 'plan_definitions_users_list',
  title: '列出套餐关联用户',
  description: '按状态、搜索词及分页参数读取指定套餐的实例及用户名，返回总数与是否还有更多',
  permission: 'plan_definitions.users',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ planId: z.string(), ...instanceFilters.shape }),
  output: definitionUsersResult,
  async handler({ env, grantId, userScope }, { planId, ...page }) {
    requireGlobalScope(userScope)
    try {
      return await listDefinitionUsers(env.DB, planId, page)
    } catch (error) {
      rethrowPlanError(error, grantId)
    }
  },
})

async function changeUserPlan(context: ActionContext, id: string, mutation: Parameters<typeof mutateInstance>[2], version?: number) {
  const { env, principal, grantId, userScope, recordActivity } = context
  try {
    const instance = await mutateInstance(env.DB, id, mutation, principal.id, version, undefined, recordActivity, {
      userScope, ...planWriteTransaction(context),
    })
    return { instance }
  } catch (error) {
    rethrowPlanError(error, grantId)
  }
}

const instanceId = z.strictObject({ id: z.string() })
const instanceResult = z.strictObject({ instance: planInstanceResult })

export const updateUserPlan = defineAdminAction({
  id: 'user_plan_update',
  title: '编辑套餐实例',
  description: '按当前版本编辑套餐实例备注或有效期。开始和到期时间使用 Unix 毫秒',
  permission: 'user_plans.update',
  risk: 'write',
  retry: 'safe',
  input: instanceId.extend(instanceEditInput.shape),
  output: instanceResult,
  handler(context, { id, version, ...changes }) {
    return changeUserPlan(context, id, { action: 'patch', ...changes }, version)
  },
})

export const renewUserPlan = defineAdminAction({
  id: 'user_plan_renew',
  title: '续期套餐实例',
  description: '从当前到期时间和当前时间中较晚者起算续期，durationSeconds 使用秒。Agent 必须提供当前实例版本',
  permission: 'user_plans.renew',
  risk: 'write',
  retry: 'safe',
  input: instanceId.extend(instanceRenewInput.shape),
  output: instanceResult,
  handler(context, { id, version, durationSeconds }) {
    if (context.grantId && version === undefined) throw apiError(400, 'VALIDATION_FAILED', '缺少套餐实例版本')
    return changeUserPlan(context, id, { action: 'renew', durationSeconds }, version)
  },
})

export const pauseUserPlan = defineAdminAction({
  id: 'user_plan_pause',
  title: '暂停套餐实例',
  description: '停止套餐实例的订阅访问，保留有效期',
  permission: 'user_plans.pause',
  risk: 'write',
  retry: 'safe',
  input: instanceId,
  output: instanceResult,
  handler: (context, { id }) => changeUserPlan(context, id, { action: 'pause' }),
})

export const resumeUserPlan = defineAdminAction({
  id: 'user_plan_resume',
  title: '恢复套餐实例',
  description: '恢复已暂停的套餐实例，保留有效期',
  permission: 'user_plans.resume',
  risk: 'write',
  retry: 'safe',
  input: instanceId,
  output: instanceResult,
  handler: (context, { id }) => changeUserPlan(context, id, { action: 'resume' }),
})

export const revokeUserPlan = defineAdminAction({
  id: 'user_plan_revoke',
  title: '撤销单笔套餐实例',
  description: '撤销指定实例、其订阅凭据及共享成员访问',
  permission: 'user_plans.revoke',
  risk: 'write',
  retry: 'safe',
  input: instanceId,
  output: z.strictObject({ id: z.string(), status: z.literal('revoked') }),
  async handler(context, { id }) {
    await changeUserPlan(context, id, { action: 'revoke' })
    return { id, status: 'revoked' as const }
  },
})

export const updatePlanDefinition = defineAdminAction({
  id: 'plan_definitions_update',
  title: '编辑套餐定义',
  description: '按当前版本编辑套餐内容、启用状态或节点组。durationSeconds 使用秒',
  permission: 'plan_definitions.update',
  risk: 'write',
  retry: 'safe',
  input: editInput.extend({ planId: z.string() }),
  output: z.strictObject({ plan: planDefinitionResult }),
  async handler(context, { planId, version, ...changes }) {
    requireGlobalScope(context.userScope)
    try {
      const plan = await updateDefinition(context.env.DB, planId, version, changes, context.principal.id, false, planWriteTransaction(context))
      return { plan }
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const archivePlanDefinition = defineAdminAction({
  id: 'plan_definitions_archive',
  title: '归档套餐定义',
  description: '按当前版本归档套餐，停止后续分配，保留已有实例',
  permission: 'plan_definitions.archive',
  risk: 'write',
  retry: 'safe',
  input: versionInput.extend({ planId: z.string() }),
  output: z.strictObject({ planId: z.string(), status: z.literal('archived') }),
  async handler(context, { planId, version }) {
    requireGlobalScope(context.userScope)
    try {
      await updateDefinition(context.env.DB, planId, version, {}, context.principal.id, true, planWriteTransaction(context))
      return { planId, status: 'archived' as const }
    } catch (error) {
      rethrowPlanError(error, context.grantId)
    }
  },
})

export const previewPlanAssignment = defineAdminAction({
  id: 'plan_assignments_preview_create',
  title: '预检批量套餐分配',
  description: '按套餐快照和用户 ID 预检批量分配，最多选择 100 名不同用户',
  permission: 'plan_assignments.preview',
  risk: 'read',
  retry: 'safe',
  input: assignmentPreview,
  output: z.strictObject({
    snapshotId: z.string(),
    plan: z.strictObject({
      name: z.string(),
      duration: z.strictObject({
        value: z.number().int().positive(),
        unit: z.enum(['second', 'day', 'week', 'month', 'year']),
      }).nullable(),
    }),
    candidates: z.array(z.strictObject({
      userId: z.string(), username: z.string(), exclusionReason: z.literal('USER_UNAVAILABLE').nullable(),
    })),
    summary: z.strictObject({ total: z.number().int(), eligible: z.number().int(), excluded: z.number().int() }),
  }),
  async handler({ env, grantId, userScope }, input) {
    if (userScope !== 'all' && input.userIds.some(id => !userScope.includes(id))) {
      throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
    }
    try {
      return await previewAssignment(env.DB, input)
    } catch (error) {
      if (grantId && error instanceof ApiError && (error.status === 404 || error.details)) {
        throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
      }
      rethrowPlanError(error, grantId)
    }
  },
})

export {
  cancelPlanAssignment, cancelUserPlansBatchRevoke, copyAggregateSubscriptionLink, copyPlanTemplate, copyUserPlanSubscriptionLink,
  createPlanAssignment, createPlanDefinition, createPlanTemplate, createPrivateTemplateBinding, createRedeemCodes,
  deletePlanDefinitionPermanent, deletePlanTemplate, deleteRedeemCode, deleteUserTemplateBinding, disableRedeemCodeBatch,
  duplicatePlanDefinition, listPlanTemplateVersions, listPlanTemplates, listRedeemCodeRedemptions, listRedeemCodesAction,
  listSubscriptions, listUserPlanMembers, listUserPlans, listUserTemplateBindings, previewUserPlan, previewUserSubscription,
  previewUserTemplateBinding, readPlanAssignment, readPlanTemplate, readUserPlansBatchRevoke, readUserSubscriptionFetchStats,
  readUserSubscriptionSummary, removeUserPlanMember, replaceUserTemplateBindings, resetAggregateSubscriptionToken,
  resetUserPlanToken, resetUserSubscriptionToken, revokeTrafficGrantAction, revokeUserPlansBatch, updatePlanTemplate,
  updateRedeemCodeAction, updateUserTemplateBinding,
} from './admin-remainder.js'

export const readPlanAssignmentVersions = defineAdminAction({
  id: 'plan_definitions_assignment_versions_list',
  title: '列出套餐分配版本',
  description: '读取可用于批量分配预检的套餐快照，创建时间使用 Unix 毫秒',
  permission: 'plan_definitions.assignment_versions',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({
    planId: z.string(),
    limit: z.number().int().min(1).max(100).default(50),
    offset: z.number().int().min(0).default(0),
  }),
  output: z.strictObject({
    versions: z.array(z.strictObject({
      id: z.string(), definition_version: z.number().int(), template_version_id: z.string().nullable(), created_at: z.number().int(),
    })),
  }),
  async handler({ env, grantId, userScope }, { planId, limit, offset }) {
    requireGlobalScope(userScope)
    // The existing web collection returns every version in one response.
    return listAssignmentVersions(env.DB, planId, grantId ? limit : -1, offset)
  },
})
