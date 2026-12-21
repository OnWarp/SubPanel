import { z } from 'zod'
import { defineAdminAction, type ActionContext } from '../admin/actions/registry.js'
import { auditStatement } from '../admin/audit.js'
import {
  cancelCompileJob, getCompileJob, listCompileItems, listCompileJobs, previewCompileBatch, readCompileCapabilities,
  retryCompileJob, runCompilePage, submitCompileBatch,
} from '../delivery/compile-admin.js'
import { batchAction, reviewBatch } from '../delivery/subscription-batch.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { activeGrant, activePlanGuard, planAudit, requestDigest, runIdempotent } from '../plans/admin-runtime.js'
import { planBatchAborted } from '../plans/service.js'
import { CLIENT_IDS } from '../renderers/index.js'
import { syncPreviewIdentity } from './import-service.js'
import { readCatalog } from './repository.js'
import { getRefreshJob, listRefreshJobs, readRefreshAttempts, readRefreshDetails, submitRefreshJob } from './refresh-jobs.js'
import { formatOverrideSchema, groupRulesSchema, MAX_NODES, sourceEgressSchema, tagsSchema } from './schema.js'
import {
  auditCatalog, cancelCatalogSync, catalogResult, confirmSourceSync, createCatalogGroup, createCatalogNode,
  createCatalogSource, createSourceSchema, deleteCatalogGroup, deleteCatalogSource, listCatalog, listGroupPlans,
  listSourceSyncRuns, nodeCreateSchema, nodePatchSchema, openCatalogApproval, previewCatalogContent,
  previewCatalogGroup, previewSourceDiff, readCatalogGroup, readNodeDetails, refreshCatalogSource, renderNodeTest,
  sourceRemovalPlan, takeMaterial, updateCatalogGroup, updateCatalogNode, updateCatalogSource,
  updateCatalogSourceEgress, updateSourceSchema,
} from './admin-service.js'

const hash = z.string().regex(/^[0-9a-f]{64}$/)
const batchSubject = z.union([
  z.string().regex(/^sub_[1-9]\d*$/u).max(32),
  z.string().regex(/^usr_[1-9]\d*$/u).max(32),
])
const sourcePublic = ['name', 'enabled', 'keepOnFailure', 'refreshIntervalMinutes', 'formatOverride'] as const
const sourceCreatePublic = ['type', ...sourcePublic] as const
const nodePublic = ['displayName', 'enabled', 'retained', 'order', 'tags', 'region'] as const
const nodeCreatePublic = ['displayName', 'originNodeId', 'enabled', 'retained', 'tags', 'region'] as const
const deleteImpact = '删除来源，并移除仅由该来源提供且未保留的节点'
const syncImpact = '按预览提交来源同步，目录版本变化后需要重新预览'
const batchImpact = '按预览提交批量订阅变更，未完成项可取消'

function requireCatalogScope(context: ActionContext) {
  if (context.userScope !== 'all') throw apiError(403, 'FORBIDDEN', '操作未获授权')
}

// Web-only request context: the triggering client address, used solely to
// resolve a "user access node" egress for the source being synced.
function webClientIp(context: ActionContext): string | undefined {
  const input = context.webInput
  if (input === null || typeof input !== 'object') return undefined
  const clientIp = (input as { clientIp?: unknown }).clientIp
  return typeof clientIp === 'string' && clientIp.trim() ? clientIp.trim() : undefined
}

function picked(value: object, keys: readonly string[]) {
  const source = value as Record<string, unknown>
  const result: Record<string, unknown> = {}
  for (const key of keys) if (source[key] !== undefined) result[key] = source[key]
  return result
}

function assertAgrees(material: object, declared: object, keys: readonly string[]) {
  if (JSON.stringify(picked(material, keys)) !== JSON.stringify(picked(declared, keys))) {
    throw apiError(400, 'VALIDATION_FAILED', '操作参数无效')
  }
}

async function assertGrant(context: ActionContext) {
  if (!context.grantId) return
  try {
    await context.env.DB.batch(activePlanGuard(context))
  } catch (error) {
    if (planBatchAborted(error)) throw apiError(403, 'FORBIDDEN', '连接不可用')
    throw error
  }
}

async function withIdempotency<T extends Record<string, unknown>>(context: ActionContext, actionId: string, key: string, params: unknown, run: () => Promise<T>) {
  return await runIdempotent(context, actionId, key, params, catalogResult, async (insert) => {
    const statements = insert({ pending: true })
    if (statements.length) await context.env.DB.batch(statements)
    try {
      return await run()
    } catch (error) {
      if (context.grantId) {
        await context.env.DB.prepare(`DELETE FROM mcp_idempotency
          WHERE grant_id=? AND action_id=? AND request_key=? AND result IS NULL`)
          .bind(context.grantId, actionId, key).run()
      }
      throw error
    }
  }) as T
}

async function loadApproval(context: ActionContext, actionId: string, approvalId: string, targetId: string, digest: string) {
  const now = Date.now()
  const approval = await context.env.DB.prepare(`SELECT expires_at, approved_at, consumed_at, target_version, grant_revision
    FROM mcp_approvals WHERE id=? AND grant_id=? AND action_id=? AND target_id=? AND parameter_digest=?`)
    .bind(approvalId, context.grantId, actionId, targetId, digest).first<{
      expires_at: number; approved_at: number | null; consumed_at: number | null; target_version: string; grant_revision: number
    }>()
  if (!approval || approval.consumed_at !== null || approval.approved_at === null || approval.expires_at <= now) {
    throw apiError(409, 'APPROVAL_EXPIRED', '请重新预览并在面板确认')
  }
  const grant = await activeGrant(context.env.DB, context.grantId, context.grantRevision)
  if (approval.grant_revision !== grant.revision) throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
  return { approval, now }
}

async function consumeApproval(context: ActionContext, approvalId: string, now: number) {
  const updated = await context.env.DB.prepare(`UPDATE mcp_approvals SET consumed_at=?
    WHERE id=? AND consumed_at IS NULL AND approved_at IS NOT NULL AND expires_at>?`)
    .bind(now, approvalId, now).run()
  if (!updated.meta.changes) throw apiError(409, 'APPROVAL_EXPIRED', '请重新预览并在面板确认')
}

async function materialPatch<T>(
  env: Env, input: { materialRef?: string; materialHash?: string }, schema: z.ZodType<T>, keys: readonly string[],
) {
  if (input.materialRef === undefined && input.materialHash === undefined) {
    const patch = picked(input, keys)
    if (!Object.keys(patch).length) throw apiError(422, 'VALIDATION_FAILED', '输入校验失败')
    const parsed = schema.safeParse(patch)
    if (!parsed.success) throw apiError(422, 'VALIDATION_FAILED', '输入校验失败')
    return parsed.data
  }
  if (!input.materialRef || !input.materialHash) throw apiError(400, 'VALIDATION_FAILED', '操作参数无效')
  const material = await takeMaterial(env, input.materialRef, input.materialHash, schema)
  assertAgrees(material as object, input, keys)
  return material
}

export const listCatalogAction = defineAdminAction({
  id: 'catalog_list',
  title: '读取节点目录',
  description: '读取来源摘要、节点安全投影和分组解析结果。响应不含凭据、订阅正文或远程地址',
  permission: 'catalog.list',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({}),
  output: catalogResult,
  async handler(context) {
    requireCatalogScope(context)
    return listCatalog(context.env)
  },
})

export const previewCatalogAction = defineAdminAction({
  id: 'catalog_preview_create',
  title: '预检目录导入',
  description: '按短时材料引用预检订阅正文。材料不进入工具参数，成功响应只包含格式、差异和安全节点投影',
  permission: 'catalog.preview',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ materialRef: z.uuid(), materialHash: hash, sourceId: z.string().optional() }),
  output: catalogResult,
  async handler(context, input) {
    requireCatalogScope(context)
    const material = await takeMaterial(context.env, input.materialRef, input.materialHash, z.object({
      content: z.string().min(1), sourceId: z.string().optional(),
    }))
    if ((material.sourceId ?? undefined) !== input.sourceId) throw apiError(400, 'VALIDATION_FAILED', '操作参数无效')
    return previewCatalogContent(context.env, material)
  },
})

export const createCatalogSourceAction = defineAdminAction({
  id: 'catalog_sources_create',
  title: '新建节点来源',
  description: `新建手动、文件或远程来源。订阅正文、地址和请求头只通过短时材料引用提交。相同重试键和材料摘要返回原结果，不同参数冲突。单次目录最多 ${MAX_NODES} 个节点`,
  permission: 'catalog.sources.create',
  risk: 'write',
  retry: 'idempotency_key',
  input: z.strictObject({
    key: z.uuid(),
    materialRef: z.uuid(),
    materialHash: hash,
    type: z.enum(['manual', 'file', 'remote']),
    name: z.string(),
    enabled: z.boolean().optional(),
    keepOnFailure: z.boolean().optional(),
    refreshIntervalMinutes: z.number().int().positive().optional(),
    formatOverride: formatOverrideSchema.optional(),
  }),
  output: catalogResult,
  async handler(context, input) {
    requireCatalogScope(context)
    const { key, materialRef, materialHash } = input
    return withIdempotency(context, 'catalog_sources_create', key, { materialHash, ...picked(input, sourceCreatePublic) }, async () => {
      const material = await takeMaterial(context.env, materialRef, materialHash, createSourceSchema)
      assertAgrees(material, input, sourceCreatePublic)
      const result = await createCatalogSource(context.env, material)
      await auditCatalog(context, 'catalog.source.create', 'catalog_source', result.source.id, { type: result.source.type })
      return result
    })
  },
})

export const updateCatalogSourceAction = defineAdminAction({
  id: 'catalog_sources_update',
  title: '更新节点来源',
  description: '更新来源名称、开关或间隔。正文、地址和请求头只通过短时材料引用提交',
  permission: 'catalog.sources.update',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({
    sourceId: z.string(),
    materialRef: z.uuid().optional(),
    materialHash: hash.optional(),
    name: z.string().optional(),
    enabled: z.boolean().optional(),
    keepOnFailure: z.boolean().optional(),
    refreshIntervalMinutes: z.number().int().positive().optional(),
    formatOverride: formatOverrideSchema.nullable().optional(),
  }),
  output: catalogResult,
  async handler(context, input) {
    requireCatalogScope(context)
    const patch = await materialPatch(context.env, input, updateSourceSchema, sourcePublic)
    const result = await updateCatalogSource(context.env, input.sourceId, patch)
    await auditCatalog(context, 'catalog.source.update', 'catalog_source', result.source.id, { fields: Object.keys(picked(patch, sourcePublic)) })
    return result
  },
})

export const updateCatalogSourceEgressAction = defineAdminAction({
  id: 'catalog_sources_egress_update',
  title: '设置来源抓取出口',
  description: '为远程订阅来源设置抓取出口：直连（默认）、指定代理节点或触发用户实际访问节点。代理节点仅支持 http、https、socks5 协议，目标地址仍只来自来源配置',
  permission: 'catalog.sources.egress',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({
    sourceId: z.string(),
    egress: sourceEgressSchema.nullable(),
  }),
  output: catalogResult,
  async handler(context, { sourceId, egress }) {
    requireCatalogScope(context)
    const result = await updateCatalogSourceEgress(context.env, sourceId, egress)
    await auditCatalog(context, 'catalog.source.egress', 'catalog_source', result.source.id, { egress: egress ?? { mode: 'direct' } })
    return result
  },
})

export const deleteCatalogSourceAction = defineAdminAction({
  id: 'catalog_sources_delete',
  title: '删除节点来源',
  description: '删除来源，并移除仅由该来源提供且未保留的节点。委托先返回预览和审批地址，管理员在面板确认后再次提交',
  permission: 'catalog.sources.delete',
  risk: 'high',
  retry: 'approval',
  input: z.strictObject({ sourceId: z.string(), approvalId: z.uuid().optional() }),
  output: catalogResult,
  async handler(context, { sourceId, approvalId }) {
    requireCatalogScope(context)
    const plan = sourceRemovalPlan(await readCatalog(context.env), sourceId)
    if (!context.grantId) {
      const result = await deleteCatalogSource(context.env, sourceId)
      await auditCatalog(context, 'catalog.source.delete', 'catalog_source', result.sourceId, { removableNodes: plan?.removableNodeIds.length ?? 0 })
      return result
    }
    if (!plan) throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
    const digest = await requestDigest({ sourceId: plan.sourceId })
    if (!approvalId) {
      const opened = await openCatalogApproval(context, 'catalog_sources_delete', plan.sourceId, digest, String(plan.revision), {
        name: plan.name, removableNodeIds: plan.removableNodeIds,
      })
      return {
        state: 'approval_required', sourceId: plan.sourceId, approvalId: opened.approvalId, approvalUrl: opened.approvalUrl,
        expiresAt: opened.expiresAt, revision: plan.revision, impact: deleteImpact, counts: { removableNodes: plan.removableNodeIds.length },
      }
    }
    await assertGrant(context)
    const gate = await loadApproval(context, 'catalog_sources_delete', approvalId, plan.sourceId, digest)
    if (gate.approval.target_version !== String(plan.revision)) throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
    const result = await deleteCatalogSource(context.env, plan.sourceId)
    await consumeApproval(context, approvalId, gate.now)
    await auditCatalog(context, 'catalog.source.delete', 'catalog_source', result.sourceId, { approvalId, removableNodes: plan.removableNodeIds.length })
    return { state: 'deleted', sourceId: result.sourceId, approvalId }
  },
})

export const refreshCatalogSourceAction = defineAdminAction({
  id: 'catalog_sources_refresh_create',
  title: '刷新或重试节点来源',
  description: '预览远程来源同步，或按拉取任务编号重试。地址和凭据来自已保存来源，不进入工具参数',
  permission: 'catalog.sources.refresh',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ sourceId: z.string(), refreshJobId: z.string().optional() }),
  output: catalogResult,
  async handler(context, { sourceId, refreshJobId }) {
    requireCatalogScope(context)
    const result = await refreshCatalogSource(context.env, sourceId, refreshJobId, { clientIp: webClientIp(context) })
    await auditCatalog(context, 'catalog.source.refresh', 'catalog_source', sourceId, { pending: Boolean(result && typeof result === 'object' && 'pending' in result && result.pending) })
    return result
  },
})

export const previewSourceDiffAction = defineAdminAction({
  id: 'catalog_sources_preview_diff_create',
  title: '预览来源同步差异',
  description: '读取已保存远程来源的同步差异。地址和凭据不进入工具参数',
  permission: 'catalog.sources.preview',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ sourceId: z.string() }),
  output: catalogResult,
  handler: async (context, { sourceId }) => {
    requireCatalogScope(context)
    const result = await previewSourceDiff(context.env, sourceId, { clientIp: webClientIp(context) })
    await auditCatalog(context, 'catalog.source.preview_diff', 'catalog_source', sourceId)
    return result
  },
})

export const confirmCatalogSyncAction = defineAdminAction({
  id: 'catalog_sources_confirm_sync_create',
  title: '提交来源同步',
  description: `按预览提交来源同步。委托先返回预览和审批地址，管理员在面板确认后再次提交。单次目录最多 ${MAX_NODES} 个节点`,
  permission: 'catalog.sources.confirm',
  risk: 'high',
  retry: 'approval',
  input: z.strictObject({ sourceId: z.string(), previewId: z.uuid(), approvalId: z.uuid().optional() }),
  output: catalogResult,
  async handler(context, { sourceId, previewId, approvalId }) {
    requireCatalogScope(context)
    if (!context.grantId) {
      const result = await confirmSourceSync(context.env, sourceId, previewId, { clientIp: webClientIp(context) })
      await auditCatalog(context, 'catalog.source.confirm_sync', 'catalog_source', sourceId)
      return result
    }
    const catalog = await readCatalog(context.env)
    const preview = await syncPreviewIdentity(context.env, previewId)
    if (!preview || preview.sourceId !== sourceId || preview.revision !== catalog.revision) {
      throw apiError(409, 'CATALOG_PREVIEW_STALE', '预览已过期或目录已变更，请重新预览')
    }
    const digest = await requestDigest({ sourceId, previewId })
    if (!approvalId) {
      const opened = await openCatalogApproval(context, 'catalog_sources_confirm_sync_create', sourceId, digest, String(catalog.revision), { previewId })
      return {
        state: 'approval_required', sourceId, previewId, approvalId: opened.approvalId, approvalUrl: opened.approvalUrl,
        expiresAt: opened.expiresAt, revision: catalog.revision, impact: syncImpact,
      }
    }
    await assertGrant(context)
    const gate = await loadApproval(context, 'catalog_sources_confirm_sync_create', approvalId, sourceId, digest)
    const live = await readCatalog(context.env)
    const fresh = await syncPreviewIdentity(context.env, previewId)
    if (gate.approval.target_version !== String(live.revision) || !fresh || fresh.sourceId !== sourceId || fresh.revision !== live.revision) {
      throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
    }
    const result = await confirmSourceSync(context.env, sourceId, previewId)
    await consumeApproval(context, approvalId, gate.now)
    await auditCatalog(context, 'catalog.source.confirm_sync', 'catalog_source', sourceId, { approvalId })
    return result
  },
})

export const cancelCatalogSyncAction = defineAdminAction({
  id: 'catalog_sources_cancel_sync_create',
  title: '取消来源同步',
  description: '取消进行中的来源同步预览',
  permission: 'catalog.sources.cancel',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ sourceId: z.string(), previewId: z.uuid().optional() }),
  output: catalogResult,
  async handler(context, { sourceId, previewId }) {
    requireCatalogScope(context)
    const result = await cancelCatalogSync(context.env, sourceId, previewId)
    await auditCatalog(context, 'catalog.source.cancel_sync', 'catalog_source', sourceId)
    return result
  },
})

export const listSourceSyncRunsAction = defineAdminAction({
  id: 'catalog_sources_sync_runs_list',
  title: '读取来源同步记录',
  description: '读取最近的来源同步记录。响应去掉实体标签，不含远程地址和凭据',
  permission: 'catalog.sources.runs',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ sourceId: z.string() }),
  output: catalogResult,
  handler: (context, { sourceId }) => {
    requireCatalogScope(context)
    return listSourceSyncRuns(context.env, sourceId)
  },
})

export const createCatalogNodeAction = defineAdminAction({
  id: 'catalog_nodes_create',
  title: '新建节点',
  description: `新建或克隆节点。连接参数只通过短时材料引用提交。相同重试键和材料摘要返回原结果。目录最多 ${MAX_NODES} 个节点`,
  permission: 'catalog.nodes.create',
  risk: 'write',
  retry: 'idempotency_key',
  input: z.strictObject({
    key: z.uuid(),
    materialRef: z.uuid(),
    materialHash: hash,
    displayName: z.string(),
    originNodeId: z.string().optional(),
    enabled: z.boolean().optional(),
    retained: z.boolean().optional(),
    tags: tagsSchema.optional(),
    region: z.string().optional(),
  }),
  output: catalogResult,
  async handler(context, input) {
    requireCatalogScope(context)
    const { key, materialRef, materialHash } = input
    return withIdempotency(context, 'catalog_nodes_create', key, { materialHash, ...picked(input, nodeCreatePublic) }, async () => {
      const material = await takeMaterial(context.env, materialRef, materialHash, nodeCreateSchema)
      assertAgrees(material, input, nodeCreatePublic)
      const result = await createCatalogNode(context.env, material)
      await auditCatalog(context, 'catalog.node.create', 'catalog_node', result.node.id)
      return result
    })
  },
})

export const updateCatalogNodeAction = defineAdminAction({
  id: 'catalog_nodes_update',
  title: '更新节点',
  description: '更新节点排序、名称或启停。连接参数只通过短时材料引用提交。排序和移动使用 order 与分组 nodeOrder',
  permission: 'catalog.nodes.update',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({
    nodeId: z.string(),
    materialRef: z.uuid().optional(),
    materialHash: hash.optional(),
    displayName: z.string().optional(),
    enabled: z.boolean().optional(),
    retained: z.boolean().optional(),
    order: z.number().int().nonnegative().optional(),
    tags: tagsSchema.optional(),
    region: z.string().optional(),
  }),
  output: catalogResult,
  async handler(context, input) {
    requireCatalogScope(context)
    const patch = await materialPatch(context.env, input, nodePatchSchema, nodePublic)
    const result = await updateCatalogNode(context.env, input.nodeId, patch)
    await auditCatalog(context, 'catalog.node.update', 'catalog_node', result.node.id, { fields: Object.keys(picked(patch, nodePublic)) })
    return result
  },
})

export const readNodeDetailsAction = defineAdminAction({
  id: 'catalog_nodes_details_create',
  title: '读取节点连接详情',
  description: '网页返回节点连接详情。委托只返回字段名、数量和是否存在传输配置，不返回明文凭据',
  permission: 'catalog.nodes.details',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ nodeId: z.string() }),
  output: catalogResult,
  handler: (context, { nodeId }) => {
    requireCatalogScope(context)
    return readNodeDetails(context.env, nodeId, !context.grantId)
  },
})

export const renderNodeTestAction = defineAdminAction({
  id: 'catalog_nodes_test_output_create',
  title: '测试节点输出',
  description: '网页返回客户端测试输出。委托只返回计数和字节数，不返回订阅正文',
  permission: 'catalog.nodes.test',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ nodeId: z.string(), client: z.enum(CLIENT_IDS) }),
  output: catalogResult,
  handler: (context, { nodeId, client }) => {
    requireCatalogScope(context)
    return renderNodeTest(context.env, nodeId, client, !context.grantId)
  },
})

const groupFields = {
  name: z.string(),
  sourceIds: z.array(z.string()),
  includedNodeIds: z.array(z.string()),
  excludedNodeIds: z.array(z.string()),
  nodeOrder: z.array(z.string()),
  rules: groupRulesSchema.optional(),
}

export const previewCatalogGroupAction = defineAdminAction({
  id: 'catalog_groups_preview_create',
  title: '预览节点组',
  description: '预览节点组匹配、排序和客户端可输出数量。不保存目录',
  permission: 'catalog.groups.preview',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({
    input: z.strictObject(groupFields),
    groupId: z.string().optional(),
    subscriptionId: z.string().max(128).optional(),
    client: z.enum(CLIENT_IDS),
  }),
  output: catalogResult,
  handler: (context, input) => {
    requireCatalogScope(context)
    return previewCatalogGroup(context.env, input)
  },
})

export const createCatalogGroupAction = defineAdminAction({
  id: 'catalog_groups_create',
  title: '新建节点组',
  description: '新建节点组，可包含来源、包含、排除和排序。相同重试键和相同参数返回原结果，不同参数冲突',
  permission: 'catalog.groups.create',
  risk: 'write',
  retry: 'idempotency_key',
  input: z.strictObject({ key: z.uuid(), ...groupFields }),
  output: catalogResult,
  async handler(context, { key, ...fields }) {
    requireCatalogScope(context)
    return withIdempotency(context, 'catalog_groups_create', key, fields, async () => {
      const result = await createCatalogGroup(context.env, fields)
      await auditCatalog(context, 'catalog.group.create', 'catalog_group', result.group?.id ?? null)
      return result
    })
  },
})

export const updateCatalogGroupAction = defineAdminAction({
  id: 'catalog_groups_update',
  title: '更新节点组',
  description: '更新节点组的来源、包含、排除和排序',
  permission: 'catalog.groups.update',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ groupId: z.string(), ...groupFields }),
  output: catalogResult,
  async handler(context, { groupId, ...fields }) {
    requireCatalogScope(context)
    const result = await updateCatalogGroup(context.env, groupId, fields)
    await auditCatalog(context, 'catalog.group.update', 'catalog_group', groupId)
    return result
  },
})

export const readCatalogGroupAction = defineAdminAction({
  id: 'catalog_groups_detail',
  title: '读取节点组',
  description: '读取节点组及其解析后的节点顺序',
  permission: 'catalog.groups.read',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ groupId: z.string() }),
  output: catalogResult,
  handler: (context, { groupId }) => {
    requireCatalogScope(context)
    return readCatalogGroup(context.env, groupId)
  },
})

export const listGroupPlansAction = defineAdminAction({
  id: 'catalog_groups_plans_list',
  title: '读取节点组关联套餐',
  description: '读取引用该节点组的套餐',
  permission: 'catalog.groups.plans',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ groupId: z.string() }),
  output: catalogResult,
  handler: (context, { groupId }) => {
    requireCatalogScope(context)
    return listGroupPlans(context.env, groupId)
  },
})

export const deleteCatalogGroupAction = defineAdminAction({
  id: 'catalog_groups_delete',
  title: '删除节点组',
  description: '删除未被套餐或模板引用的节点组。仍被引用时返回冲突，不进入审批',
  permission: 'catalog.groups.delete',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ groupId: z.string() }),
  output: catalogResult,
  async handler(context, { groupId }) {
    requireCatalogScope(context)
    const result = await deleteCatalogGroup(context.env, groupId)
    await auditCatalog(context, 'catalog.group.delete', 'catalog_group', result.groupId)
    return result
  },
})

export const listCatalogRefreshJobs = defineAdminAction({
  id: 'catalog_refresh_jobs_list',
  title: '读取目录拉取任务',
  description: '读取最近的目录拉取任务及进度计数',
  permission: 'catalog.refresh.list',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({}),
  output: catalogResult,
  handler: (context) => {
    requireCatalogScope(context)
    return listRefreshJobs(context.env.DB).then((jobs) => ({ jobs }))
  },
})

export const createCatalogRefreshJob = defineAdminAction({
  id: 'catalog_refresh_jobs_create',
  title: '创建目录拉取任务',
  description: '按请求编号创建目录拉取任务。相同请求编号返回已有任务。网页返回任务对象，委托可看到是否新建',
  permission: 'catalog.refresh.create',
  risk: 'write',
  retry: 'idempotency_key',
  input: z.strictObject({ requestId: z.uuid(), key: z.uuid() }),
  output: catalogResult,
  async handler(context, { requestId, key }) {
    requireCatalogScope(context)
    return withIdempotency(context, 'catalog_refresh_jobs_create', key, { requestId }, async () => {
      const submitted = await submitRefreshJob(context.env, requestId)
      if (submitted.created) await auditCatalog(context, 'catalog.refresh_job.create', 'catalog_refresh_job', submitted.job.id)
      return submitted
    })
  },
})

export const readCatalogRefreshJob = defineAdminAction({
  id: 'catalog_refresh_jobs_detail',
  title: '读取目录拉取任务',
  description: '读取一个目录拉取任务的状态和进度',
  permission: 'catalog.refresh.read',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ jobId: z.string() }),
  output: catalogResult,
  handler: async (context, { jobId }) => {
    requireCatalogScope(context)
    return { job: await getRefreshJob(context.env.DB, jobId) }
  },
})

export const listCatalogRefreshItems = defineAdminAction({
  id: 'catalog_refresh_jobs_items_list',
  title: '读取目录拉取明细',
  description: '下载目录拉取任务的逐项结果',
  permission: 'catalog.refresh.items',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ jobId: z.string() }),
  output: catalogResult,
  async handler(context, { jobId }) {
    requireCatalogScope(context)
    const job = await getRefreshJob(context.env.DB, jobId)
    return readRefreshDetails(context.env.DB, job.id)
  },
})

export const listCatalogRefreshAttempts = defineAdminAction({
  id: 'catalog_refresh_jobs_attempts_list',
  title: '读取目录拉取尝试',
  description: '按游标分页读取目录拉取尝试，每页 50 条',
  permission: 'catalog.refresh.attempts',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ jobId: z.string(), beforeTime: z.string().optional(), beforeId: z.string().optional() }),
  output: catalogResult,
  async handler(context, input) {
    requireCatalogScope(context)
    const job = await getRefreshJob(context.env.DB, input.jobId)
    const cursor = z.object({ time: z.iso.datetime(), id: z.uuid() }).optional().safeParse(
      input.beforeTime !== undefined || input.beforeId !== undefined ? { time: input.beforeTime, id: input.beforeId } : undefined,
    )
    if (!cursor.success) throw apiError(400, 'REFRESH_CURSOR_INVALID', '尝试记录游标无效')
    return readRefreshAttempts(context.env.DB, job.id, cursor.data)
  },
})

export const listCompileJobsAction = defineAdminAction({
  id: 'compile_jobs_list',
  title: '读取编译任务',
  description: '读取编译任务状态。kind 为 subscription-batch 时只返回批量订阅任务',
  permission: 'compile_jobs.list',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ kind: z.string().optional() }),
  output: catalogResult,
  handler: (context, { kind }) => {
    requireCatalogScope(context)
    return listCompileJobs(context.env.DB, kind)
  },
})

export const readCompileJob = defineAdminAction({
  id: 'compile_jobs_detail',
  title: '读取编译任务',
  description: '读取一个编译任务的状态、进度和错误码',
  permission: 'compile_jobs.read',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ jobId: z.string() }),
  output: catalogResult,
  async handler(context, { jobId }) {
    requireCatalogScope(context)
    return { job: await getCompileJob(context.env.DB, jobId) }
  },
})

export const readCompileJobItems = defineAdminAction({
  id: 'compile_jobs_items_list',
  title: '读取编译任务明细',
  description: '下载批量编译任务的逐项结果',
  permission: 'compile_jobs.items',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ jobId: z.string() }),
  output: catalogResult,
  handler: (context, { jobId }) => {
    requireCatalogScope(context)
    return listCompileItems(context.env.DB, jobId)
  },
})

export const readCompileJobCapabilities = defineAdminAction({
  id: 'compile_jobs_batch_capabilities_list',
  title: '读取批量编译能力',
  description: '读取统一订阅批量操作是否可用',
  permission: 'compile_jobs.capabilities',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({}),
  output: catalogResult,
  handler: (context) => {
    requireCatalogScope(context)
    return readCompileCapabilities(context.env.DB)
  },
})

export const previewCompileJobBatch = defineAdminAction({
  id: 'compile_jobs_batch_preview_create',
  title: '预检批量订阅变更',
  description: '预检批量订阅变更。输入最多 1000 条标识，统一订阅复核最多 32 个用户',
  permission: 'compile_jobs.preview',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ ids: z.array(batchSubject).min(1).max(1000), operation: batchAction }),
  output: catalogResult,
  handler: (context, input) => {
    requireCatalogScope(context)
    return previewCompileBatch(context.env, input, context.principal.id)
  },
})

export const createCompileJobBatch = defineAdminAction({
  id: 'compile_jobs_batch_create',
  title: '提交批量订阅变更',
  description: '按预览提交批量订阅变更。委托先返回预览和审批地址，管理员在面板确认后创建任务。可用任务编号查询进度、下载逐项结果并取消剩余项。输入最多 1000 条标识，统一订阅复核最多 32 个用户',
  permission: 'compile_jobs.batch',
  risk: 'high',
  retry: 'approval',
  input: z.strictObject({
    ids: z.array(batchSubject).min(1).max(1000),
    operation: batchAction,
    previewId: z.uuid(),
    fingerprint: z.string().length(43),
    approvalId: z.uuid().optional(),
  }),
  output: catalogResult,
  async handler(context, { approvalId, ...confirmation }) {
    requireCatalogScope(context)
    if (!context.grantId) return submitCompileBatch(context.env, context.principal.id, confirmation, planAudit(context))
    const digest = await requestDigest(confirmation)
    if (!approvalId) {
      const reviewed = await reviewBatch(context.env, { ids: confirmation.ids, operation: confirmation.operation }, context.principal.id, confirmation.previewId)
      if (reviewed.preview.fingerprint !== confirmation.fingerprint) throw apiError(409, 'BATCH_PREVIEW_STALE', '预览已过期，请重新预览')
      const opened = await openCatalogApproval(context, 'compile_jobs_batch_create', confirmation.previewId, digest, confirmation.fingerprint, {
        ids: confirmation.ids, operation: confirmation.operation, previewId: confirmation.previewId, fingerprint: confirmation.fingerprint,
        selected: reviewed.preview.selected, affected: reviewed.preview.affected, missing: reviewed.preview.missing,
      })
      return {
        state: 'approval_required', approvalId: opened.approvalId, approvalUrl: opened.approvalUrl, expiresAt: opened.expiresAt,
        previewId: confirmation.previewId, fingerprint: confirmation.fingerprint, count: reviewed.preview.selected,
        affected: reviewed.preview.affected, missing: reviewed.preview.missing, impact: batchImpact,
      }
    }
    await assertGrant(context)
    const gate = await loadApproval(context, 'compile_jobs_batch_create', approvalId, confirmation.previewId, digest)
    if (gate.approval.target_version !== confirmation.fingerprint) throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
    const db = context.env.DB
    try {
      const submitted = await submitCompileBatch(context.env, context.principal.id, confirmation, { ...planAudit(context), approvalId }, [
        ...activePlanGuard(context, gate.now),
        db.prepare(`UPDATE mcp_approvals SET consumed_at=? WHERE id=? AND consumed_at IS NULL AND approved_at IS NOT NULL AND expires_at>?`)
          .bind(gate.now, approvalId, gate.now),
        db.prepare(`INSERT INTO system_settings(key, value, updated_at) SELECT 'plan_write_conflict', NULL, '' WHERE changes()<>1`),
      ])
      if (!submitted.created) {
        const row = await db.prepare('SELECT consumed_at FROM mcp_approvals WHERE id=?').bind(approvalId).first<{ consumed_at: number | null }>()
        if (row?.consumed_at === null) await consumeApproval(context, approvalId, gate.now)
      }
      return submitted
    } catch (error) {
      if (planBatchAborted(error) || (error instanceof ApiError && error.code === 'BATCH_PREVIEW_STALE')) {
        throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
      }
      throw error
    }
  },
})

export const runCompileJob = defineAdminAction({
  id: 'compile_jobs_run',
  title: '推进编译任务',
  description: '推进一个批量编译任务的下一页。返回任务进度',
  permission: 'compile_jobs.run',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ jobId: z.string() }),
  output: catalogResult,
  async handler(context, { jobId }) {
    requireCatalogScope(context)
    return runCompilePage(context.env, jobId, auditStatement(context.env.DB, context.principal.id,
      'compile_job.run', 'compile_job', jobId, planAudit(context), undefined, true))
  },
})

export const cancelCompileJobAction = defineAdminAction({
  id: 'compile_jobs_cancel',
  title: '取消编译任务剩余项',
  description: '取消编译任务尚未完成的项目，已完成的项目保持不变',
  permission: 'compile_jobs.cancel',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ jobId: z.string() }),
  output: catalogResult,
  async handler(context, { jobId }) {
    requireCatalogScope(context)
    return cancelCompileJob(context.env.DB, jobId, auditStatement(context.env.DB, context.principal.id,
      'compile_job.cancel', 'compile_job', jobId, planAudit(context), undefined, true))
  },
})

export const retryCompileJobAction = defineAdminAction({
  id: 'compile_jobs_retry',
  title: '重试编译任务',
  description: '为未完成的批量项目生成新的预览。旧编译任务返回停用',
  permission: 'compile_jobs.retry',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ jobId: z.string() }),
  output: catalogResult,
  handler: (context, { jobId }) => {
    requireCatalogScope(context)
    return retryCompileJob(context.env, jobId, context.principal.id)
  },
})
