import { z } from 'zod'
import { expiryFromDuration } from '../../shared/subscription-duration.js'
import { apiError } from '../platform/api-error.js'
import { hashToken } from '../platform/crypto.js'
import type { DataEnv } from '../db/module-switch.js'
import { durationSchema } from './duration-schema.js'
import { bindingConfigSchema, type templateStatusSchema } from './entitlement-templates.js'
import { bindingConflict, subscriptionNotFound } from './user-access.js'
import { findDefinition, planMetadata } from './plans.js'
import { planUserEnabled, readPlanUser } from '../plans/entitlements.js'
import { type PlanDefinitionRow, type UserPlanRow } from '../plans/repository.js'
import { definitionStatus, prepareInstanceGrant, requireInBatch, commit } from '../plans/service.js'
import { revokeTargetCredentials } from '../plans/tokens.js'

export const maxBindings = 32
const epoch = z.number().int().min(-8_640_000_000_000_000).max(8_640_000_000_000_000)
const expiry = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('default') }),
  z.strictObject({ type: z.literal('duration'), duration: durationSchema }),
  z.strictObject({ type: z.literal('absolute'), expiresAt: epoch }),
  z.strictObject({ type: z.literal('permanent') }),
])
const id = z.string().min(1).max(128)
const timing = { expiry: expiry.default({ type: 'default' }), startsAt: epoch.optional() }
const request = { requestId: id, expectedRevision: z.number().int().nonnegative() }
export const bindingInput = z.discriminatedUnion('mode', [
  z.strictObject({ ...request, mode: z.literal('assign'), ...timing }),
  z.strictObject({ ...request, mode: z.literal('renew'), expiry: expiry.default({ type: 'default' }) }),
  z.strictObject({ ...request, mode: z.enum(['pause', 'resume', 'revoke']) }),
])
export const replaceInput = z.discriminatedUnion('mode', [
  z.strictObject({ ...request, ...timing, mode: z.literal('replace'), oldTemplateId: id, newTemplateId: id }),
  z.strictObject({ ...request, ...timing, mode: z.literal('replaceAll'), confirm: z.literal(true), newTemplateId: id }),
])

export type Binding = {
  template_id: string
  starts_at: number
  expires_at: number | null
  status: 'active' | 'paused' | 'revoked'
  revision: number
}
type Template = {
  template_status: z.infer<typeof templateStatusSchema>
  template_revision: number
  owner_user_id: string | null
  version_id: string | null
  schema_version: number | null
  config_json: string | null
}
export type BindingRow = Binding & Template & {
  plan_enabled?: number | null
  plan_traffic_gb?: number | null
  plan_speed_mbps?: number | null
  plan_device_limit?: number | null
}

async function definitionBinding(db: D1Database, definition: PlanDefinitionRow): Promise<Template> {
  const metadata = planMetadata(definition.remark)
  const members = await db.prepare(`SELECT node_id FROM plan_node_members
    WHERE plan_id=? AND relation='included' ORDER BY position, node_id`)
    .bind(definition.id).all<{ node_id: string }>()
  return {
    template_status: definitionStatus(definition), template_revision: definition.version,
    owner_user_id: definition.owner_user_id, version_id: definition.id, schema_version: 1,
    config_json: JSON.stringify({
      duration: metadata.template_duration ??
        { unit: 'day', value: Math.min(36500, Math.max(1, Math.ceil((definition.duration_seconds ?? 0) / 86400))) },
      quotaBytes: metadata.old_quota_bytes ?? null, resetPolicy: 'none',
      nodeIds: [...new Set([
        ...members.results.map(member => member.node_id),
        ...(Array.isArray(metadata.direct_node_ids) ? metadata.direct_node_ids : []),
      ])],
      limits: { speedLimitMbps: definition.source_type === 'template' ? metadata.old_speed_limit_mbps ?? 0 : 0 },
    }),
  }
}

function bindingSnapshot(row: UserPlanRow, templateId = row.plan_id): Binding {
  return { template_id: templateId, starts_at: row.starts_at, expires_at: row.expires_at,
    status: row.status, revision: row.version }
}

async function bindingInstances(db: D1Database, userId: string, includeRevoked = true, liveDefinitionsOnly = false) {
  return (await db.prepare(`SELECT i.* FROM user_plans i JOIN plan_definitions p ON p.id=i.plan_id
    WHERE i.user_id=? AND (p.owner_user_id IS NULL OR p.owner_user_id=i.user_id)
      ${liveDefinitionsOnly ? 'AND i.p5_snapshot_id IS NULL' : ''}
      ${includeRevoked ? '' : "AND i.status<>'revoked'"} ORDER BY i.updated_at DESC,i.id`)
    .bind(userId).all<UserPlanRow>()).results
}

export async function readBindings(db: D1Database, userId: string, includeRevoked = true, liveDefinitionsOnly = false) {
  const rows = await bindingInstances(db, userId, includeRevoked, liveDefinitionsOnly)
  const definitions = new Map<string, Promise<BindingRow | null>>()
  const bindings = await Promise.all(rows.map(async row => {
    let projection = definitions.get(row.plan_id)
    if (!projection) {
      projection = (async () => {
        const definition = await findDefinition(db, row.plan_id)
        if (!definition) return null
        const metadata = planMetadata(definition.remark)
        return {
          ...await definitionBinding(db, definition), ...bindingSnapshot(row),
          plan_enabled: Number(definitionStatus(definition) === 'enabled'),
          plan_traffic_gb: Number(metadata.old_traffic_gb ?? 0),
          plan_speed_mbps: definition.source_type === 'template' ? 0 : Number(metadata.old_speed_limit_mbps ?? 0),
          plan_device_limit: Number(metadata.old_device_limit ?? 0),
        }
      })()
      definitions.set(row.plan_id, projection)
    }
    const definition = await projection
    return definition ? { ...definition, ...bindingSnapshot(row) } : null
  }))
  return bindings.filter((row): row is NonNullable<typeof row> => row !== null)
}

export function bindingConfig(template: Template) {
  if (template.schema_version !== 1 || !template.config_json) {
    throw apiError(409, 'ENTITLEMENT_VERSION_UNAVAILABLE', '模板版本不可用')
  }
  return bindingConfigSchema.parse(JSON.parse(template.config_json))
}

type Operation = z.infer<typeof bindingInput> | z.infer<typeof replaceInput>
  | { mode: 'redeem'; requestId: string; expectedRevision: number; expiry: { type: 'duration'; duration: z.infer<typeof durationSchema> } }
export type BindingChange = { before: Binding | null; after: Binding }

const iso = (date: number | null) => date === null ? null : new Date(date).toISOString()

export function bindingView(row: Binding) {
  return {
    templateId: row.template_id, status: row.status, revision: row.revision,
    startsAt: iso(row.starts_at), expiresAt: iso(row.expires_at),
  }
}

export function changesView(changes: BindingChange[]) {
  return changes.map(({ before, after }) => ({
    before: before ? bindingView(before) : null,
    after: bindingView(after),
  }))
}
export async function readBindingRevision(db: D1Database, userId: string) {
  return (await db.prepare('SELECT max(revision) AS revision FROM user_binding_requests WHERE user_id=?')
    .bind(userId).first<number>('revision')) ?? 0
}

export async function planBinding(db: D1Database, userId: string, templateId: string, input: Operation, now: number) {
  const [user, revision, instances, definition] = await Promise.all([
    readPlanUser(db, userId), readBindingRevision(db, userId), bindingInstances(db, userId), findDefinition(db, templateId),
  ])
  if (!planUserEnabled(user)) throw subscriptionNotFound()
  if (input.expectedRevision !== revision) throw bindingConflict()
  const target = definition?.id ?? templateId
  const rows = instances.map(row => ({ row, binding: bindingSnapshot(row, row.plan_id === target ? templateId : row.plan_id) }))
  const candidates = rows.filter(({ row }) => row.plan_id === target)
  const prior = candidates.find(({ row }) => row.status !== 'revoked') ?? candidates[0]
  const before = prior?.binding ?? null
  const assigning = ['assign', 'renew', 'replace', 'replaceAll', 'redeem'].includes(input.mode)
  const validDefinition = definition && definitionStatus(definition) === 'enabled' &&
    (definition.owner_user_id === null || definition.owner_user_id === userId)
  const template = validDefinition && (assigning || input.mode === 'resume') ? definition : null
  if ((assigning || input.mode === 'resume') && !template) throw subscriptionNotFound()

  let starts_at = before?.starts_at ?? now
  let expires_at = before?.expires_at ?? null
  let status: Binding['status'] = 'active'
  if ('expiry' in input && template) {
    if (input.mode === 'renew' && before?.status !== 'active') throw bindingConflict()
    if (input.mode === 'redeem' && before && before.status !== 'active') throw bindingConflict()
    if (input.mode !== 'renew' && input.mode !== 'redeem') starts_at = ('startsAt' in input ? input.startsAt : undefined) ?? now
    const preservePermanent = before !== null && before.status !== 'revoked' && before.expires_at === null
    if (preservePermanent) starts_at = Math.min(starts_at, before.starts_at)
    const base = input.mode === 'redeem' ? now
      : input.mode === 'renew' ? Math.max(now, before?.expires_at ?? now) : starts_at
    const rule = input.expiry
    if (input.mode === 'renew' && rule.type === 'absolute') {
      throw apiError(400, 'BINDING_TIME_INVALID', '续期需要相对时长或永久有效期')
    }
    expires_at = preservePermanent || rule.type === 'permanent'
      ? null : rule.type === 'absolute' ? rule.expiresAt
        : rule.type === 'duration' ? expiryFromDuration(base, rule.duration)
          : definition?.duration_seconds == null ? null : base + definition.duration_seconds * 1000
    if (!epoch.safeParse(starts_at).success || (expires_at !== null &&
      (!epoch.safeParse(expires_at).success || expires_at <= starts_at))) {
      throw apiError(400, 'BINDING_TIME_INVALID', '授权有效期无效')
    }
  } else {
    if (!before || before.status === 'revoked' || (input.mode === 'resume' && before.status !== 'paused')) {
      throw bindingConflict()
    }
    status = input.mode === 'pause' ? 'paused' : input.mode === 'revoke' ? 'revoked' : 'active'
  }
  const changes: BindingChange[] = [{ before, after: { template_id: templateId, starts_at, expires_at, status, revision: (before?.status === 'revoked' && assigning ? 0 : before?.revision ?? 0) + 1 } }]
  const oldDefinition = input.mode === 'replace' ? await findDefinition(db, input.oldTemplateId) : null
  const replaced = rows.filter(({ row }) => row.status !== 'revoked' && row.plan_id !== target &&
    (input.mode === 'replaceAll' || (input.mode === 'replace' && row.plan_id === (oldDefinition?.id ?? input.oldTemplateId))))
  if (input.mode === 'replace' && replaced.length !== 1) throw bindingConflict()
  for (const { row, binding } of replaced) {
    const prior = input.mode === 'replace' ? { ...binding, template_id: input.oldTemplateId } : binding
    changes.push({ before: prior, after: { ...prior, status: 'revoked', revision: row.version + 1 } })
  }
  const count = instances.filter(row => row.status !== 'revoked').length
    + changes.reduce((delta, { before, after }) => delta + Number(after.status !== 'revoked')
      - Number(before !== null && before.status !== 'revoked'), 0)
  if (count > maxBindings) throw apiError(409, 'BINDING_LIMIT', '授权模板数量超出限制')
  return { changes, templateRevision: template?.version ?? null,
    targets: [before?.status === 'revoked' && assigning ? null : prior?.row ?? null, ...replaced.map(({ row }) => row)],
    definition, activeCount: instances.filter(row => row.status !== 'revoked').length,
  }
}

type BindingResult = { revision: number; changes: BindingChange[] }
type PlanOperation = { action: 'grant' | 'renew' | 'switch' | 'revoke'; planId?: string; note: string;
  requestId: string; expectedRevision: number }

export function mutateBinding(env: DataEnv, userId: string, templateId: string, input: Operation, actor: string, now = Date.now(),
  additionalStatements?: (changes: BindingChange[], timestamp: string) => D1PreparedStatement[],
): Promise<BindingResult> {
  return commitBinding(env, userId, input, actor, now,
    () => planBinding(env.DB, userId, templateId, input, now), templateId, additionalStatements,
    input.mode === 'redeem' ? 'redeem' : 'admin')
}

export function mutatePlanBinding(env: DataEnv, userId: string, input: PlanOperation, actor: string, now: number) {
  return commitBinding(env, userId, input, actor, now, async () => {
    const rows = await bindingInstances(env.DB, userId, false)
    const [existing] = rows
    if (rows.length > 1 || (input.action === 'grant' && existing)) {
      throw apiError(409, 'ENTITLEMENT_EXISTS', '请直接管理用户模板授权')
    }
    if (input.action !== 'grant' && !existing) throw apiError(409, 'ENTITLEMENT_MISSING', '没有可操作的订阅计划')
    const target = input.action === 'renew' || input.action === 'revoke' ? existing.plan_id : input.planId ?? ''
    const definition = await findDefinition(env.DB, target)
    if (input.action !== 'revoke') {
      if (!definition) throw apiError(404, 'PLAN_NOT_FOUND', '计划不存在')
      if (definitionStatus(definition) !== 'enabled') throw apiError(409, 'PLAN_DISABLED', '计划已停用')
    }
    const expiry = { type: 'default' } as const
    const request = { requestId: input.requestId, expectedRevision: input.expectedRevision }
    const operation: Operation = input.action === 'revoke' ? { ...request, mode: 'revoke' }
      : input.action === 'switch' && definition?.id !== existing.plan_id
        ? { ...request, mode: 'replace', oldTemplateId: existing.plan_id, newTemplateId: target, expiry }
        : { ...request, mode: input.action === 'grant' ? 'assign' : 'renew', expiry }
    return planBinding(env.DB, userId, target, operation, now)
  })
}

async function commitBinding(env: DataEnv, userId: string, input: Operation | PlanOperation, actor: string, now: number,
  prepare: () => ReturnType<typeof planBinding>, templateId?: string,
  additionalStatements?: (changes: BindingChange[], timestamp: string) => D1PreparedStatement[],
  source: UserPlanRow['source'] = 'admin',
): Promise<BindingResult> {
  const { DB: db } = env
  const requestHash = await hashToken(JSON.stringify([actor, templateId, input]))
  const replay = async () => {
    const row = await db.prepare('SELECT request_hash,revision,changes_json FROM user_binding_requests WHERE user_id=? AND request_id=?')
      .bind(userId, input.requestId).first<{ request_hash: string; revision: number; changes_json: string }>()
    if (!row) return
    if (row.request_hash !== requestHash) throw bindingConflict()
    return { revision: row.revision, changes: JSON.parse(row.changes_json) as BindingChange[] }
  }
  const previous = await replay()
  if (previous) return previous
  try {
    const { changes, targets, templateRevision, definition, activeCount } = await prepare()
    const stamp = new Date(now).toISOString()
    const revision = Math.max(1, input.expectedRevision) + 1
    const statements = [
      requireInBatch(db, `EXISTS (SELECT 1 FROM users WHERE id=? AND enabled=1 AND deleted_at IS NULL)
        AND coalesce((SELECT max(revision) FROM user_binding_requests WHERE user_id=?),0)=?
        AND (SELECT count(*) FROM user_plans WHERE user_id=? AND status<>'revoked')=?`,
      userId, userId, input.expectedRevision, userId, activeCount),
    ]
    if (templateRevision !== null && definition) {
      statements.push(requireInBatch(db, `EXISTS (SELECT 1 FROM plan_definitions WHERE id=? AND version=?
        AND enabled=1 AND archived_at IS NULL AND (owner_user_id IS NULL OR owner_user_id=?))`,
      definition.id, templateRevision, userId))
    }
    for (const [index, { after }] of changes.entries()) {
      const prior = targets[index]
      if (prior) {
        statements.push(requireInBatch(db, 'EXISTS (SELECT 1 FROM user_plans WHERE id=? AND version=?)', prior.id, prior.version),
          db.prepare(`UPDATE user_plans SET starts_at=?,expires_at=?,status=?,version=?,updated_at=?,
            remark=coalesce(?,remark) WHERE id=?`).bind(after.starts_at, after.expires_at, after.status,
            after.revision, stamp, 'note' in input && index === 0 ? input.note : null, prior.id))
        if (after.status === 'revoked') statements.push(...revokeTargetCredentials(db, 'package', prior.id, stamp))
      } else if (definition) {
        const grant = await prepareInstanceGrant(env, {
          userId, planId: definition.id, startsAt: after.starts_at, expiresAt: after.expires_at,
          source, sourceId: input.requestId, remark: 'note' in input ? input.note : null, actor,
          action: 'plan.instance.assign', detail: { userId, planId: definition.id }, stamp,
        })
        statements.push(...grant.statements)
      }
    }
    statements.push(db.prepare(`INSERT INTO user_binding_requests
      (user_id,request_id,actor,request_hash,changes_json,revision,created_at) VALUES (?,?,?,?,?,?,?)`)
      .bind(userId, input.requestId, actor, requestHash, JSON.stringify(changes), revision, stamp))
    if (additionalStatements) statements.push(...additionalStatements(changes, stamp))
    await commit(db, statements, bindingConflict)
    return { revision, changes }
  } catch (error) {
    const committed = await replay()
    if (committed) return committed
    throw error
  }
}

export async function mutateBindingsByUser(
  env: DataEnv, items: readonly { userId: string; templateId: string; input: Operation }[], actor: string,
) {
  if (items.length > maxBindings || new Set(items.map(item => item.userId)).size !== items.length) {
    throw apiError(400, 'BINDING_BATCH_INVALID', '批量请求必须按用户分项')
  }
  const results: PromiseSettledResult<BindingResult>[] = []
  for (const item of items) {
    const [result] = await Promise.allSettled([mutateBinding(env, item.userId, item.templateId, item.input, actor)])
    results.push(result)
  }
  return results
}
