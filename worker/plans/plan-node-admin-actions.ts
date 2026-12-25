import { z } from 'zod'
import { defineAdminAction, type ActionContext } from '../admin/actions/registry.js'
import { inboundFilterSchema, regionLabelSchema, renameRuleSchema } from '../catalog/node-rules.js'
import { apiError } from '../platform/api-error.js'
import {
  backfillPlanNodes, listPlanNodeCandidates, listPlanNodes, nodeRegionResultSchema,
  planNodeCandidatesResultSchema, planNodesBackfillResultSchema, planNodesResultSchema,
  planSourceRuleInputSchema, sourceInboundResultSchema, updateNodeRegion, updatePlanNodes,
  updatePlanOutboundRename, updatePlanSourceRules, updateSourceInbound,
} from './plan-nodes.js'

// Stage A plan-node actions. Legacy group actions stay registered for one
// compatibility release; these are the direct plan<->node surface.

function requireScope(context: ActionContext) {
  if (context.userScope !== 'all') throw apiError(403, 'FORBIDDEN', '操作未获授权')
}

const planId = z.string().min(1).max(512)
const nodeIds = z.array(z.string().regex(/^node_[1-9]\d*$/)).max(200)

export const listPlanNodesAction = defineAdminAction({
  id: 'plan_nodes_list',
  title: '读取套餐节点成员',
  description: '读取套餐直含节点成员、来源纳入规则、出站重命名与模式。mode 为 legacy-groups 表示尚未回填、仍走旧分组路径',
  permission: 'plan_definitions.nodes.list',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({ planId }),
  output: planNodesResultSchema,
  async handler(context, { planId: id }) {
    requireScope(context)
    return listPlanNodes(context.env, id)
  },
})

export const listPlanNodeCandidatesAction = defineAdminAction({
  id: 'plan_nodes_candidates',
  title: '筛选套餐候选节点',
  description: '按地区标注、来源或名称筛选可加入套餐的节点，并标出每个节点当前与套餐的关系',
  permission: 'plan_definitions.nodes.list',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({
    planId,
    region: regionLabelSchema.optional(),
    sourceId: z.string().regex(/^src_[1-9]\d*$/).optional(),
    search: z.string().max(128).optional(),
  }),
  output: planNodeCandidatesResultSchema,
  async handler(context, { planId: id, region, sourceId, search }) {
    requireScope(context)
    return listPlanNodeCandidates(context.env, id, { region, sourceId, search })
  },
})

export const updatePlanNodesAction = defineAdminAction({
  id: 'plan_nodes_update',
  title: '更新套餐节点成员',
  description: '逐节点设置与套餐的关系：included 加入、excluded 排除（同时阻止来源自动纳入）、cleared 清除关系（被自动纳入规则覆盖的节点会在下次同步重新加入）',
  permission: 'plan_definitions.nodes.update',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({
    planId,
    includedNodeIds: nodeIds.optional(),
    excludedNodeIds: nodeIds.optional(),
    clearedNodeIds: nodeIds.optional(),
  }),
  output: planNodesResultSchema,
  async handler(context, { planId: id, ...update }) {
    requireScope(context)
    return updatePlanNodes(context.env, id, update)
  },
})

export const updatePlanSourceRulesAction = defineAdminAction({
  id: 'plan_source_rules_update',
  title: '更新套餐来源纳入规则',
  description: '整表替换套餐的来源纳入规则。autoInclude 开启后，该来源同步到的节点自动加入套餐，可用 regions 限定地区标注；逐节点 excluded 始终优先',
  permission: 'plan_definitions.nodes.update',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({
    planId,
    rules: z.array(planSourceRuleInputSchema).max(64),
  }),
  output: planNodesResultSchema,
  async handler(context, { planId: id, rules }) {
    requireScope(context)
    return updatePlanSourceRules(context.env, id, rules)
  },
})

export const updatePlanOutboundRenameAction = defineAdminAction({
  id: 'plan_outbound_rename_update',
  title: '更新套餐出站重命名',
  description: '设置套餐订阅生成时的节点重命名规则（关键词替换、前缀模板 {plan}、去前缀），不改库内节点名。rename 为 null 清除规则',
  permission: 'plan_definitions.nodes.update',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({ planId, rename: renameRuleSchema.nullable() }),
  output: planNodesResultSchema,
  async handler(context, { planId: id, rename }) {
    requireScope(context)
    return updatePlanOutboundRename(context.env, id, rename)
  },
})

export const updateSourceInboundAction = defineAdminAction({
  id: 'catalog_sources_inbound_update',
  title: '更新来源入站筛选与重命名',
  description: '设置来源同步入站的信息节点筛选（默认关键词过滤官网/订阅/有效期等，filter 为 null 恢复默认）与入站重命名（替换、前缀模板 {source}、去前缀，原始名保留）。下次同步生效，被过滤节点计数与名称可见',
  permission: 'catalog.sources.inbound',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({
    sourceId: z.string().regex(/^src_[1-9]\d*$/),
    filter: inboundFilterSchema.nullable().optional(),
    rename: renameRuleSchema.nullable().optional(),
  }),
  output: sourceInboundResultSchema,
  async handler(context, { sourceId, filter, rename }) {
    requireScope(context)
    return updateSourceInbound(context.env, sourceId, { filter, rename })
  },
})

export const updateNodeRegionAction = defineAdminAction({
  id: 'catalog_nodes_region_update',
  title: '修正节点地区标注',
  description: '手动修正节点地区标注，修正后同步不再自动覆盖。regionLabel 为 null 清除手动修正并按原始名重新判定',
  permission: 'catalog.nodes.region',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({
    nodeId: z.string().regex(/^node_[1-9]\d*$/),
    regionLabel: regionLabelSchema.nullable(),
  }),
  output: nodeRegionResultSchema,
  async handler(context, { nodeId, regionLabel }) {
    requireScope(context)
    return updateNodeRegion(context.env, nodeId, regionLabel)
  },
})

export const backfillPlanNodesAction = defineAdminAction({
  id: 'plan_nodes_backfill',
  title: '回填套餐节点成员',
  description: '幂等回填：把每个套餐经旧分组可见的节点集固化为直含成员、来源绑定转为纳入规则、补齐地区标注，并逐套餐报告新旧节点集差异。已有成员与排除关系不覆盖，可重复执行',
  permission: 'plan_definitions.nodes.backfill',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({}),
  output: planNodesBackfillResultSchema,
  async handler(context) {
    requireScope(context)
    return backfillPlanNodes(context.env)
  },
})
