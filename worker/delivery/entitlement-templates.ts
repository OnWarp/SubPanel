import { z } from 'zod'
import { nodeIdSchema } from '../catalog/schema.js'
import { auditStatement } from '../admin/audit.js'
import { planDefinitions, type PlanDefinitionRow } from '../plans/repository.js'
import { commit, definitionStatus, requireInBatch } from '../plans/service.js'
import { planMetadata } from './plans.js'
import { apiError } from '../platform/api-error.js'
import { durationSchema } from './duration-schema.js'

export const bytesPerGiB = 1024 ** 3

const MAX_TEMPLATE_SELECTIONS = 100

function uniqueIds(schema: typeof nodeIdSchema) {
  return z.array(schema).max(MAX_TEMPLATE_SELECTIONS).refine((ids) => new Set(ids).size === ids.length, '重复选择')
}

export const directNodeIdsSchema = uniqueIds(nodeIdSchema)
// Binding configs carry the plan's full member set, which the node picker
// can grow past the direct-selection input cap; the aggregate output limit
// is enforced when subscriptions are compiled.
export const bindingConfigSchema = z.object({
  duration: durationSchema,
  quotaBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
  resetPolicy: z.literal('none'),
  nodeIds: z.array(nodeIdSchema).max(10_000)
    .refine((ids) => new Set(ids).size === ids.length, '重复选择'),
  limits: z.object({
    speedLimitMbps: z.number().int().nonnegative().max(1_000_000),
  }).strict(),
}).strict()

export const entitlementConfigSchema = z.object({
  ...bindingConfigSchema.shape,
  nodeIds: directNodeIdsSchema,
}).strict().refine(
  (config) => config.nodeIds.length > 0, '请选择节点',
)

export const templateStatusSchema = z.enum(['enabled', 'disabled', 'archived'])
export const templateInputSchema = z.object({
  name: z.string().trim().min(1).max(128),
  description: z.string().trim().max(2000).default(''),
  allowRedemption: z.boolean().default(false),
  config: entitlementConfigSchema,
}).strict()

export const templatePatchSchema = z.object({
  name: templateInputSchema.shape.name.optional(),
  description: z.string().trim().max(2000).optional(),
  allowRedemption: z.boolean().optional(),
  config: entitlementConfigSchema.optional(),
  status: templateStatusSchema.optional(),
  expectedRevision: z.number().int().positive(),
}).strict()

type TemplateInput = z.infer<typeof templateInputSchema>
type TemplatePatch = z.infer<typeof templatePatchSchema>
type Status = z.infer<typeof templateStatusSchema>
const durationSeconds = { day: 86400, week: 604800, month: 2592000, year: 31536000 }
const missing = () => apiError(404, 'ENTITLEMENT_TEMPLATE_NOT_FOUND', '订阅模板不存在')
const conflict = () => apiError(409, 'ENTITLEMENT_TEMPLATE_CONFLICT', '模板已更新，请刷新后重试')

async function templateDto(db: D1Database, row: PlanDefinitionRow) {
  const metadata = planMetadata(row.remark)
  const [members, counts] = await Promise.all([
    db.prepare(`SELECT node_id FROM plan_node_members WHERE plan_id=? AND relation='included'
      ORDER BY position, node_id`).bind(row.id).all<{ node_id: string }>(),
    db.prepare(`SELECT count(*) AS instances,
      count(DISTINCT CASE WHEN status<>'revoked' THEN user_id END) AS users
      FROM user_plans WHERE plan_id=?`).bind(row.id).first<{ instances: number; users: number }>(),
  ])
  const config = {
    duration: durationSchema.parse(metadata.template_duration ??
      { unit: 'day', value: Math.min(36500, Math.max(1, Math.ceil((row.duration_seconds ?? 0) / 86400))) }),
    nodeIds: [...new Set([
      ...members.results.map(member => member.node_id),
      ...directNodeIdsSchema.parse(metadata.direct_node_ids ?? []),
    ])],
    quotaBytes: Number(metadata.old_quota_bytes) || null,
    resetPolicy: 'none' as const,
    limits: { speedLimitMbps: Number(metadata.old_speed_limit_mbps ?? 0) },
  }
  const createdBy = String(metadata.template_created_by ?? '')
  return {
    id: row.id, name: row.name, description: row.description, status: definitionStatus(row),
    allowRedemption: row.owner_user_id === null && Boolean(metadata.allow_redemption),
    revision: row.version, ownerUserId: row.owner_user_id, createdBy, createdAt: row.created_at, updatedAt: row.updated_at,
    subscriptionCount: counts?.instances ?? 0, boundUserCount: counts?.users ?? 0,
    currentVersion: {
      id: typeof metadata.template_version_id === 'string' ? metadata.template_version_id : row.id,
      number: row.version, schemaVersion: 1, config, createdBy, createdAt: row.updated_at,
    },
  }
}

async function findTemplate(db: D1Database, id: string) {
  return db.prepare(`SELECT * FROM plan_definitions WHERE source_type='template'
    AND (id=?1 OR source_id=?1) ORDER BY id=?1 DESC LIMIT 1`).bind(id).first<PlanDefinitionRow>()
}

export async function listEntitlementTemplates(db: D1Database, status?: Status) {
  const { results } = await db.prepare(`SELECT * FROM plan_definitions WHERE source_type='template'
    ORDER BY updated_at DESC,id`).all<PlanDefinitionRow>()
  return Promise.all(results.filter(row => !status || definitionStatus(row) === status).map(row => templateDto(db, row)))
}

export async function getEntitlementTemplate(db: D1Database, id: string) {
  const row = await findTemplate(db, id)
  if (!row) throw missing()
  return templateDto(db, row)
}

export async function listEntitlementVersions(db: D1Database, id: string) {
  const template = await getEntitlementTemplate(db, id)
  return [{ ...template.currentVersion, subscriptionCount: template.subscriptionCount }]
}

export function versionUnavailable(): never {
  throw apiError(409, 'ENTITLEMENT_VERSION_UNAVAILABLE', '模板已更新、停用或归档，请重新选择模板')
}

export async function getIssuableVersion(db: D1Database, id: string) {
  const row = await db.prepare(`SELECT * FROM plan_definitions WHERE source_type='template'
    AND (id=?1 OR json_extract(remark,'$.template_version_id')=?1) AND enabled=1 AND archived_at IS NULL`)
    .bind(id).first<PlanDefinitionRow>()
  if (!row) versionUnavailable()
  const template = await templateDto(db, row)
  return { ...template.currentVersion, name: row.name }
}

export async function getRedemptionVersion(db: D1Database, id: string, name: string) {
  return { ...await getIssuableVersion(db, id), name }
}

function selectionGuards(db: D1Database, config: TemplateInput['config']) {
  const nodes = JSON.stringify(config.nodeIds)
  return [
    requireInBatch(db, '(SELECT count(*) FROM nodes WHERE enabled=1 AND id IN (SELECT value FROM json_each(?)))=?',
      nodes, config.nodeIds.length),
  ]
}

function writeMembers(db: D1Database, id: string, nodeIds: string[], now: string) {
  return db.prepare(`INSERT INTO plan_node_members
    (plan_id, node_id, relation, position, origin, created_at, updated_at)
    SELECT ?, selected.value, 'included', selected.key, 'manual', ?, ?
    FROM json_each(?) AS selected WHERE 1
    ON CONFLICT(plan_id, node_id) DO UPDATE SET relation='included', origin='manual',
      position=excluded.position, updated_at=excluded.updated_at`)
    .bind(id, now, now, JSON.stringify(nodeIds))
}

function templateMetadata(input: TemplateInput, actor: string, previous?: PlanDefinitionRow) {
  const metadata = planMetadata(previous?.remark ?? null)
  return JSON.stringify({
    ...metadata,
    template_created_by: metadata.template_created_by ?? actor,
    template_version_id: crypto.randomUUID(),
    allow_redemption: input.allowRedemption,
    template_duration: input.config.duration,
    direct_node_ids: input.config.nodeIds,
    old_quota_bytes: input.config.quotaBytes,
    old_speed_limit_mbps: input.config.limits.speedLimitMbps,
  })
}

export async function createEntitlementTemplate(db: D1Database, input: TemplateInput, actor: string,
  status: 'enabled' | 'disabled' = 'enabled', ownerUserId?: string,
  transaction?: { auditDetail?: Record<string, unknown>; statements?: (id: string) => D1PreparedStatement[] }) {
  if (ownerUserId && input.allowRedemption) {
    throw apiError(422, 'REDEMPTION_PRIVATE_TEMPLATE', '专属模板不可兑换')
  }
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  await commit(db, [
    ...selectionGuards(db, input.config),
    planDefinitions.prepareCreate(db, {
      id, name: input.name, description: input.description, remark: templateMetadata(input, actor),
      duration_seconds: input.config.duration.value * durationSeconds[input.config.duration.unit],
      enabled: status === 'enabled' ? 1 : 0, owner_user_id: ownerUserId ?? null, archived_at: null,
      source_type: 'template', source_id: id, version: 1, outbound_rename: null, created_at: now, updated_at: now,
    }),
    writeMembers(db, id, input.config.nodeIds, now),
    ...(transaction?.statements?.(id) ?? []),
    auditStatement(db, actor, 'plan.definition.create', 'plan_definition', id, transaction?.auditDetail ?? {}),
  ])
  return getEntitlementTemplate(db, id)
}

export async function updateEntitlementTemplate(db: D1Database, id: string, input: TemplatePatch, actor: string,
  auditDetail?: Record<string, unknown>) {
  const row = await findTemplate(db, id)
  if (!row) throw missing()
  if (row.version !== input.expectedRevision) throw conflict()
  if (row.archived_at !== null) throw apiError(409, 'ENTITLEMENT_TEMPLATE_ARCHIVED', '模板已归档')
  const current = await templateDto(db, row)
  const config = input.config ?? current.currentVersion.config
  const template = {
    config, name: input.name ?? row.name, description: input.description ?? row.description,
    allowRedemption: input.allowRedemption ?? current.allowRedemption,
  }
  if (row.owner_user_id && template.allowRedemption) {
    throw apiError(422, 'REDEMPTION_PRIVATE_TEMPLATE', '专属模板不可兑换')
  }
  const status = input.status ?? current.status
  const now = new Date().toISOString()
  await commit(db, [
    requireInBatch(db, 'EXISTS (SELECT 1 FROM plan_definitions WHERE id=? AND version=?)', row.id, row.version),
    ...(input.config ? selectionGuards(db, input.config) : []),
    db.prepare(`UPDATE plan_definitions SET name=?,description=?,remark=?,duration_seconds=?,enabled=?,
      archived_at=?,updated_at=?,version=version+1 WHERE id=?`).bind(template.name, template.description,
      templateMetadata(template, actor, row),
      input.config ? config.duration.value * durationSeconds[config.duration.unit] : row.duration_seconds,
      Number(status === 'enabled'), status === 'archived' ? now : null, now, row.id),
    ...(input.config ? [
      db.prepare(`DELETE FROM plan_node_members WHERE plan_id=? AND relation='included'
        AND node_id NOT IN (SELECT value FROM json_each(?))`).bind(row.id, JSON.stringify(config.nodeIds)),
      writeMembers(db, row.id, config.nodeIds, now),
    ] : []),
    auditStatement(db, actor, 'plan.definition.update', 'plan_definition', row.id, auditDetail ?? {}),
  ], conflict)
  return getEntitlementTemplate(db, row.id)
}
