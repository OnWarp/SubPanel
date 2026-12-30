import { z } from 'zod'
import {
  defaultInboundFilter, inboundFilterSchema, parseRenameRule, regionLabelForName,
  regionLabelSchema, renameRuleSchema, type InboundFilter, type RenameRule,
} from '../catalog/node-rules.js'
import { readCatalog, writeCatalog } from '../catalog/repository.js'
import { autoIncludeMembers } from '../catalog/d1-repository.js'
import { CATALOG_D1_READY_KEY, isModuleReady, type DataEnv } from '../db/module-switch.js'
import { apiError } from '../platform/api-error.js'

// Plan-node membership service: plans contain nodes directly through
// plan_node_members (included/excluded) and plan_source_rules auto-include.

export const planNodeRelationSchema = z.enum(['included', 'excluded'])

export const planSourceRuleInputSchema = z.strictObject({
  sourceId: z.string().regex(/^src_[1-9]\d*$/),
  autoInclude: z.boolean(),
  regions: z.array(regionLabelSchema).min(1).max(8).optional(),
})

const nodeSummarySchema = z.strictObject({
  nodeId: z.string(),
  displayName: z.string(),
  originalName: z.string().nullable(),
  protocol: z.string(),
  regionLabel: regionLabelSchema.nullable(),
  sourceIds: z.array(z.string()),
  enabled: z.boolean(),
  relation: planNodeRelationSchema.nullable(),
  origin: z.enum(['manual', 'backfill', 'auto']).nullable(),
})

export const planNodesResultSchema = z.strictObject({
  planId: z.string(),
  planName: z.string(),
  members: z.array(nodeSummarySchema),
  sourceRules: z.array(z.strictObject({
    sourceId: z.string(),
    sourceName: z.string().nullable(),
    autoInclude: z.boolean(),
    regions: z.array(regionLabelSchema).nullable(),
  })),
  outboundRename: renameRuleSchema.nullable(),
})
export type PlanNodesResult = z.infer<typeof planNodesResultSchema>

export const planNodeCandidatesResultSchema = z.strictObject({
  planId: z.string(),
  candidates: z.array(nodeSummarySchema),
})

type MemberRow = {
  node_id: string
  relation: 'included' | 'excluded'
  origin: 'manual' | 'backfill' | 'auto'
  position: number
}

async function requirePlan(db: D1Database, planId: string) {
  const plan = await db.prepare(
    'SELECT id, name, outbound_rename FROM plan_definitions WHERE id = ?',
  ).bind(planId).first<{ id: string; name: string; outbound_rename: string | null }>()
  if (!plan) throw apiError(404, 'PLAN_NOT_FOUND', '套餐不存在')
  return plan
}

async function readMembers(db: D1Database, planId: string): Promise<MemberRow[]> {
  const { results } = await db.prepare(
    'SELECT node_id, relation, origin, position FROM plan_node_members WHERE plan_id = ? ORDER BY position, node_id',
  ).bind(planId).all<MemberRow>()
  return results
}

async function readSourceRules(db: D1Database, planId: string) {
  const { results } = await db.prepare(`SELECT r.source_id, r.auto_include, r.regions, s.name AS source_name
    FROM plan_source_rules r LEFT JOIN sources s ON s.id = r.source_id
    WHERE r.plan_id = ? ORDER BY r.source_id`).bind(planId)
    .all<{ source_id: string; auto_include: number; regions: string | null; source_name: string | null }>()
  return results.map(row => ({
    sourceId: row.source_id,
    sourceName: row.source_name,
    autoInclude: row.auto_include === 1,
    regions: row.regions ? regionLabelSchema.array().parse(JSON.parse(row.regions)) : null,
  }))
}

function summarizeNode(
  node: {
    id: string; displayName: string; originalName?: string; protocol: string
    regionLabel?: string; sourceIds: string[]; enabled: boolean
  },
  member?: MemberRow,
): z.infer<typeof nodeSummarySchema> {
  return {
    nodeId: node.id,
    displayName: node.displayName,
    originalName: node.originalName ?? null,
    protocol: node.protocol,
    regionLabel: (node.regionLabel as z.infer<typeof regionLabelSchema> | undefined) ?? null,
    sourceIds: node.sourceIds,
    enabled: node.enabled,
    relation: member?.relation ?? null,
    origin: member?.origin ?? null,
  }
}

export async function listPlanNodes(env: DataEnv, planId: string): Promise<PlanNodesResult> {
  const plan = await requirePlan(env.DB, planId)
  const [catalog, members, sourceRules] = await Promise.all([
    readCatalog(env),
    readMembers(env.DB, planId),
    readSourceRules(env.DB, planId),
  ])
  const byId = new Map(catalog.nodes.map(node => [node.id, node]))
  return {
    planId: plan.id,
    planName: plan.name,
    members: members.flatMap(member => {
      const node = byId.get(member.node_id)
      return node ? [summarizeNode(node, member)] : []
    }),
    sourceRules,
    outboundRename: parseRenameRule(plan.outbound_rename) ?? null,
  }
}

export async function listPlanNodeCandidates(
  env: DataEnv,
  planId: string,
  filters: { region?: string; sourceId?: string; search?: string } = {},
) {
  await requirePlan(env.DB, planId)
  const [catalog, members] = await Promise.all([readCatalog(env), readMembers(env.DB, planId)])
  const memberByNode = new Map(members.map(member => [member.node_id, member]))
  const search = filters.search?.trim().toLowerCase()
  const candidates = catalog.nodes
    .filter(node => !filters.region || node.regionLabel === filters.region)
    .filter(node => !filters.sourceId || node.sourceIds.includes(filters.sourceId))
    .filter(node => !search
      || node.displayName.toLowerCase().includes(search)
      || (node.originalName ?? '').toLowerCase().includes(search))
    .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id))
    .map(node => summarizeNode(node, memberByNode.get(node.id)))
  return { planId, candidates }
}

export type PlanNodeUpdate = {
  includedNodeIds?: string[]
  excludedNodeIds?: string[]
  clearedNodeIds?: string[]
}

// Setting a relation is explicit: included/excluded upsert a member row,
// cleared deletes it. Note that clearing a node covered by an auto-include
// source rule lets the next catalog write re-add it; exclude it instead to
// keep it out permanently.
export async function updatePlanNodes(
  env: DataEnv,
  planId: string,
  update: PlanNodeUpdate,
  now = new Date().toISOString(),
): Promise<PlanNodesResult> {
  await requirePlan(env.DB, planId)
  const catalog = await readCatalog(env)
  const known = new Set(catalog.nodes.map(node => node.id))
  const included = [...new Set(update.includedNodeIds ?? [])]
  const excluded = [...new Set(update.excludedNodeIds ?? [])]
  const cleared = [...new Set(update.clearedNodeIds ?? [])]
  const overlap = included.filter(id => excluded.includes(id) || cleared.includes(id))
    .concat(excluded.filter(id => cleared.includes(id)))
  if (overlap.length) throw apiError(400, 'VALIDATION_FAILED', '同一节点不能同时设置多种关系')
  for (const id of [...included, ...excluded, ...cleared]) {
    if (!known.has(id)) throw apiError(404, 'NODE_NOT_FOUND', '节点不存在')
  }
  const statements: D1PreparedStatement[] = []
  for (const [relation, ids] of [['included', included], ['excluded', excluded]] as const) {
    for (const nodeId of ids) {
      statements.push(env.DB.prepare(`INSERT INTO plan_node_members
        (plan_id, node_id, relation, position, origin, created_at, updated_at)
        VALUES (?, ?, ?, COALESCE((SELECT max(position) + 1 FROM plan_node_members WHERE plan_id = ?), 0), 'manual', ?, ?)
        ON CONFLICT(plan_id, node_id) DO UPDATE SET relation = excluded.relation,
          origin = 'manual', updated_at = excluded.updated_at`)
        .bind(planId, nodeId, relation, planId, now, now))
    }
  }
  for (const nodeId of cleared) {
    statements.push(env.DB.prepare(
      'DELETE FROM plan_node_members WHERE plan_id = ? AND node_id = ?',
    ).bind(planId, nodeId))
  }
  if (statements.length) await env.DB.batch(statements)
  return listPlanNodes(env, planId)
}

export async function updatePlanSourceRules(
  env: DataEnv,
  planId: string,
  rules: z.infer<typeof planSourceRuleInputSchema>[],
  now = new Date().toISOString(),
): Promise<PlanNodesResult> {
  await requirePlan(env.DB, planId)
  if (!await isModuleReady(env.DB, CATALOG_D1_READY_KEY)) {
    throw apiError(409, 'CATALOG_NOT_READY', '节点目录尚未迁移')
  }
  const { results } = await env.DB.prepare('SELECT id FROM sources').all<{ id: string }>()
  const known = new Set(results.map(source => source.id))
  for (const rule of rules) {
    if (!known.has(rule.sourceId)) throw apiError(404, 'SOURCE_NOT_FOUND', '来源不存在')
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM plan_source_rules WHERE plan_id = ?').bind(planId),
    ...rules.map(rule => env.DB.prepare(`INSERT INTO plan_source_rules
      (plan_id, source_id, auto_include, regions, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(planId, rule.sourceId, rule.autoInclude ? 1 : 0,
        rule.regions ? JSON.stringify(rule.regions) : null, now, now)),
    autoIncludeMembers(env.DB, now, planId),
  ])
  return listPlanNodes(env, planId)
}

export async function updatePlanOutboundRename(
  env: DataEnv,
  planId: string,
  rename: RenameRule | null,
  now = new Date().toISOString(),
): Promise<PlanNodesResult> {
  await requirePlan(env.DB, planId)
  await env.DB.prepare('UPDATE plan_definitions SET outbound_rename = ?, updated_at = ? WHERE id = ?')
    .bind(rename ? JSON.stringify(rename) : null, now, planId).run()
  return listPlanNodes(env, planId)
}

export const sourceInboundResultSchema = z.strictObject({
  sourceId: z.string(),
  inboundFilter: inboundFilterSchema,
  inboundRename: renameRuleSchema.nullable(),
  lastFilteredCount: z.number().int().nonnegative().nullable(),
  lastFilteredNames: z.array(z.string()),
})

// filter = null restores the default keyword filter; rename = null clears
// the inbound rename layer. Changes apply on the next sync of the source.
export async function updateSourceInbound(
  env: DataEnv,
  sourceId: string,
  input: { filter?: InboundFilter | null; rename?: RenameRule | null },
  now = new Date().toISOString(),
) {
  const catalog = await readCatalog(env)
  const source = catalog.sources.find(candidate => candidate.id === sourceId)
  if (!source) throw apiError(404, 'SOURCE_NOT_FOUND', '来源不存在')
  const next = {
    ...source,
    inboundFilter: input.filter === undefined ? source.inboundFilter : input.filter ?? undefined,
    inboundRename: input.rename === undefined ? source.inboundRename : input.rename ?? undefined,
    updatedAt: now,
  }
  const saved = await writeCatalog(env, {
    ...catalog,
    sources: catalog.sources.map(candidate => candidate.id === sourceId ? next : candidate),
  }, now)
  const stored = saved.sources.find(candidate => candidate.id === sourceId)!
  return {
    sourceId,
    inboundFilter: stored.inboundFilter ?? defaultInboundFilter(),
    inboundRename: stored.inboundRename ?? null,
    lastFilteredCount: stored.lastFilteredCount ?? null,
    lastFilteredNames: stored.lastFilteredNames ?? [],
  }
}

export const nodeRegionResultSchema = z.strictObject({
  nodeId: z.string(),
  regionLabel: regionLabelSchema.nullable(),
  regionLabelManual: z.boolean(),
})

// regionLabel = null clears the manual correction and reclassifies from the
// original inbound name immediately.
export async function updateNodeRegion(
  env: DataEnv,
  nodeId: string,
  regionLabel: z.infer<typeof regionLabelSchema> | null,
  now = new Date().toISOString(),
) {
  const catalog = await readCatalog(env)
  const node = catalog.nodes.find(candidate => candidate.id === nodeId)
  if (!node) throw apiError(404, 'NODE_NOT_FOUND', '节点不存在')
  const next = regionLabel === null
    ? {
      ...node,
      regionLabelManual: undefined,
      regionLabel: regionLabelForName(node.originalName ?? node.displayName),
      updatedAt: now,
    }
    : { ...node, regionLabel, regionLabelManual: true, updatedAt: now }
  const saved = await writeCatalog(env, {
    ...catalog,
    nodes: catalog.nodes.map(candidate => candidate.id === nodeId ? next : candidate),
  }, now)
  const stored = saved.nodes.find(candidate => candidate.id === nodeId)!
  return {
    nodeId,
    regionLabel: stored.regionLabel ?? null,
    regionLabelManual: stored.regionLabelManual ?? false,
  }
}

