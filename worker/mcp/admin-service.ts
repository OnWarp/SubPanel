import { broadcastActionId, confirmBroadcast } from '../admin/mail-jobs.js'
import { auditStatement } from '../admin/audit.js'
import type { ActionContext } from '../admin/actions/registry.js'
import { confirmDomainApproval, isDomainApproval } from '../domains/admin-approval.js'
import { siteApprovalActions } from '../site/admin-approval.js'
import { confirmInvitePurge, invitePurgeActionId } from '../accounts/invite-approval.js'
import { clientAppDeleteActionId, confirmClientAppDelete } from '../client-apps/approval.js'
import { findAccountUserById } from '../accounts/repository.js'
import { confirmCatalogApproval, readCatalogApprovalView } from '../catalog/admin-service.js'
import { registeredClients } from './clients.js'
import { mcpEnabledKey, mcpIsEnabled, type Grant } from './oauth.js'
import { apiError } from '../platform/api-error.js'
import { decodeCursor, encodeCursor } from '../platform/cursor.js'
import { activeGrant, activePlanGuard, approvalAddress, planAudit, requestDigest } from '../plans/admin-runtime.js'
import { planBatchAborted, requireInBatch } from '../plans/service.js'
import { z } from 'zod'

export const agentConnectionReadPermission = 'mcp.connections.read'
export const agentConnectionWritePermission = 'mcp.connections.write'
export const agentServicePermission = 'mcp.service.update'
export const agentApprovalReadPermission = 'mcp.approvals.read'
export const agentApprovalDecidePermission = 'mcp.approvals.decide'
const serviceActionId = 'agent_service_update'
const serviceTarget = 'mcp_service'
const permissionsSchema = z.array(z.string())
const scopeSchema = z.strictObject({ users: z.union([z.literal('all'), z.array(z.string())]) })
const cursorKey = /^\d+:[A-Za-z0-9_-]+$/

type ServiceSnapshot = { value: string | null; updatedAt: string | null; connections: number; tasks: number }

const grantStillValid = `EXISTS (SELECT 1 FROM mcp_grants g WHERE g.id=mcp_approvals.grant_id AND g.admin_id=? AND g.session_version=?
  AND g.revision=mcp_approvals.grant_revision AND g.revoked_at IS NULL AND g.paused_at IS NULL AND g.expires_at>?)
  AND EXISTS (SELECT 1 FROM system_settings WHERE key='mcp_enabled' AND value='true')`

function connectionStatus(row: Pick<Grant, 'expires_at' | 'paused_at' | 'revoked_at'>) {
  if (row.revoked_at !== null) return 'revoked' as const
  if (row.expires_at <= Date.now()) return 'expired' as const
  if (row.paused_at !== null) return 'paused' as const
  return 'active' as const
}

async function countTasks(db: D1Database) {
  try {
    const row = await db.prepare("SELECT count(*) AS total FROM mcp_cleanup_jobs WHERE state IN ('queued', 'running')")
      .first<{ total: number }>()
    return Number(row?.total ?? 0)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('no such table')) return 0
    throw error
  }
}

async function serviceSnapshot(db: D1Database): Promise<ServiceSnapshot> {
  const now = Date.now()
  const [setting, connections, tasks] = await Promise.all([
    db.prepare('SELECT value, updated_at AS updatedAt FROM system_settings WHERE key=?')
      .bind(mcpEnabledKey).first<{ value: string; updatedAt: string }>(),
    db.prepare('SELECT count(*) AS total FROM mcp_grants WHERE revoked_at IS NULL AND expires_at>?')
      .bind(now).first<{ total: number }>(),
    countTasks(db),
  ])
  return {
    value: setting?.value ?? null,
    updatedAt: setting?.updatedAt ?? null,
    connections: Number(connections?.total ?? 0),
    tasks,
  }
}

function sameSnapshot(live: ServiceSnapshot, version: string) {
  try {
    return JSON.stringify(live) === version
  } catch {
    return false
  }
}

export async function listAgentConnections(context: ActionContext, input: { limit?: number; cursor?: string }) {
  const { DB: db } = context.env
  const limit = input.limit ?? 100
  const values: unknown[] = []
  let cursorClause = ''
  if (input.cursor) {
    const key = decodeCursor(input.cursor, cursorKey)
    const split = key.indexOf(':')
    cursorClause = 'WHERE created_at < ? OR (created_at = ? AND id < ?)'
    values.push(Number(key.slice(0, split)), Number(key.slice(0, split)), key.slice(split + 1))
  }
  const rows = await db.prepare(`SELECT id, admin_id, client_id, permissions, resource_scope, last_used_at, expires_at, paused_at, revoked_at, created_at
    FROM mcp_grants ${cursorClause} ORDER BY created_at DESC, id DESC LIMIT ?`).bind(...values, limit + 1).all<Pick<Grant,
      'id' | 'admin_id' | 'client_id' | 'permissions' | 'resource_scope' | 'expires_at' | 'paused_at' | 'revoked_at'> & {
        last_used_at: number | null
        created_at: number
      }>()
  const page = rows.results.slice(0, limit)
  const connections = await Promise.all(page.map(async row => ({
    id: row.id,
    administrator: (await findAccountUserById(context.env, row.admin_id))?.username ?? row.admin_id,
    client: registeredClients.find(client => client.id === row.client_id)?.name ?? row.client_id,
    permissions: permissionsSchema.parse(JSON.parse(row.permissions)),
    scope: scopeSchema.parse(JSON.parse(row.resource_scope)).users,
    lastUsedAt: row.last_used_at,
    status: connectionStatus(row),
  })))
  const last = page.at(-1)
  let address: string | null = null
  if (context.grantId) {
    const grant = await db.prepare('SELECT resource FROM mcp_grants WHERE id=?').bind(context.grantId).first<{ resource: string }>()
    address = grant?.resource ?? null
  }
  return {
    enabled: await mcpIsEnabled(db),
    address,
    connections,
    ...(rows.results.length > limit && last ? { nextCursor: encodeCursor(`${last.created_at}:${last.id}`) } : {}),
  }
}

export async function updateAgentConnection(context: ActionContext, input: {
  id: string
  action: 'pause' | 'revoke' | 'restrict'
  permissions?: string[]
}) {
  const { DB: db } = context.env
  const row = await db.prepare('SELECT id, permissions, revision FROM mcp_grants WHERE id=? AND revoked_at IS NULL')
    .bind(input.id).first<Pick<Grant, 'id' | 'permissions' | 'revision'>>()
  if (!row) throw apiError(404, 'OBJECT_NOT_FOUND', '连接不存在')
  const now = Date.now()
  const statement = input.action === 'restrict'
    ? db.prepare('UPDATE mcp_grants SET permissions=?, revision=revision+1 WHERE id=? AND revision=?')
      .bind(JSON.stringify([...new Set(input.permissions ?? [])]), input.id, row.revision)
    : db.prepare(`UPDATE mcp_grants SET ${input.action === 'pause' ? 'paused_at' : 'revoked_at'}=?, revision=revision+1 WHERE id=? AND revision=?`)
      .bind(now, input.id, row.revision)
  if (input.action === 'restrict') {
    const current = permissionsSchema.parse(JSON.parse(row.permissions))
    if ((input.permissions ?? []).some(permission => !current.includes(permission))) {
      throw apiError(400, 'VALIDATION_FAILED', '扩大权限时需要重新授权')
    }
  }
  const before = activePlanGuard(context)
  const results = await db.batch([
    ...before,
    statement,
    auditStatement(db, context.principal.id, 'agent_connection_update', 'mcp_grant', input.id, {
      action: input.action,
      ...(input.action === 'restrict' ? { permissions: [...new Set(input.permissions ?? [])] } : {}),
      ...planAudit(context),
    }, undefined, true),
  ])
  if (!results[before.length]?.meta.changes) throw apiError(409, 'VERSION_CONFLICT', '连接已更新')
  return { ok: true as const }
}

async function previewServiceDisable(context: ActionContext) {
  const db = context.env.DB
  const grant = await activeGrant(db, context.grantId, context.grantRevision)
  const snapshot = await serviceSnapshot(db)
  if (snapshot.value !== 'true') throw apiError(409, 'VERSION_CONFLICT', '接入状态已变化')
  const approvalId = crypto.randomUUID()
  const expiresAt = Date.now() + 600_000
  await db.prepare(`INSERT INTO mcp_approvals
    (id, grant_id, action_id, target_id, parameter_digest, target_version, grant_revision, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(
    approvalId, context.grantId, serviceActionId, serviceTarget, await requestDigest({ enabled: false }),
    JSON.stringify(snapshot), grant.revision, expiresAt,
  ).run()
  return {
    state: 'approval_required' as const,
    enabled: false,
    approvalId,
    approvalUrl: approvalAddress(grant.resource, approvalId),
    expiresAt,
    affectedConnections: snapshot.connections,
    affectedTasks: snapshot.tasks,
  }
}

async function applyServiceChange(context: ActionContext, enabled: boolean, extra: D1PreparedStatement[] = []) {
  const db = context.env.DB
  const now = new Date().toISOString()
  const write = db.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .bind(mcpEnabledKey, JSON.stringify(enabled), now)
  try {
    await db.batch([
      ...activePlanGuard(context),
      ...extra,
      write,
      auditStatement(db, context.principal.id, serviceActionId, 'system', serviceTarget, { enabled, ...planAudit(context) }),
    ])
  } catch (error) {
    if (planBatchAborted(error)) throw apiError(409, 'APPROVAL_EXPIRED', '审批已失效，请重新预览')
    throw error
  }
}

export async function updateAgentService(context: ActionContext, input: { enabled: boolean; issuer?: string | null; approvalId?: string }) {
  const db = context.env.DB
  const current = await mcpIsEnabled(db)
  if (!context.grantId) {
    if (input.enabled && !input.issuer) throw apiError(400, 'INVALID_REQUEST', '请先配置 Agent 服务域名')
    await applyServiceChange(context, input.enabled)
    return { enabled: input.enabled }
  }
  if (input.enabled) {
    if (!current) throw apiError(403, 'FORBIDDEN', '请在管理面板重新启用接入')
    return { enabled: true }
  }
  if (!current) return { enabled: false }
  if (!input.approvalId) return previewServiceDisable(context)
  const snapshot = await serviceSnapshot(db)
  const stored = await db.prepare('SELECT target_version FROM mcp_approvals WHERE id=? AND action_id=?')
    .bind(input.approvalId, serviceActionId).first<{ target_version: string }>()
  if (!stored || !sameSnapshot(snapshot, stored.target_version)) {
    throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
  }
  const now = Date.now()
  const consume = db.prepare(`UPDATE mcp_approvals SET consumed_at=?
    WHERE id=? AND grant_id=? AND grant_revision=? AND action_id=? AND target_id=? AND parameter_digest=?
    AND target_version=? AND approved_at IS NOT NULL AND approved_by=? AND consumed_at IS NULL AND expires_at>?`)
    .bind(now, input.approvalId, context.grantId, context.grantRevision, serviceActionId, serviceTarget,
      await requestDigest({ enabled: false }), JSON.stringify(snapshot), context.principal.id, now)
  await applyServiceChange(context, false, [consume, requireInBatch(db, 'changes()=1')])
  return { enabled: false }
}

function serviceView(view: { id: string; expiresAt: number; approvedAt: number | null; client: string }, version: string) {
  const snapshot = JSON.parse(version) as ServiceSnapshot
  return {
    id: view.id,
    actionId: serviceActionId,
    targetId: serviceTarget,
    enabled: false,
    affectedConnections: snapshot.connections,
    affectedTasks: snapshot.tasks,
    expiresAt: view.expiresAt,
    approvedAt: view.approvedAt,
    client: view.client,
  }
}

export async function readAgentApproval(env: Env, adminId: string, approvalId: string) {
  const db = env.DB
  const kind = await db.prepare(`SELECT a.action_id AS actionId, a.target_version AS targetVersion FROM mcp_approvals a
    JOIN mcp_grants g ON g.id=a.grant_id
    WHERE a.id=? AND g.admin_id=? AND a.consumed_at IS NULL`).bind(approvalId, adminId).first<{ actionId: string; targetVersion: string }>()
  if (!kind) throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
  if (kind.actionId === serviceActionId) {
    const view = await db.prepare(`SELECT a.id, a.expires_at AS expiresAt, a.approved_at AS approvedAt, g.client_id AS client
      FROM mcp_approvals a JOIN mcp_grants g ON g.id=a.grant_id
      WHERE a.id=? AND g.admin_id=? AND a.action_id=? AND a.consumed_at IS NULL`)
      .bind(approvalId, adminId, serviceActionId).first<{ id: string; expiresAt: number; approvedAt: number | null; client: string }>()
    if (!view || !sameSnapshot(await serviceSnapshot(db), kind.targetVersion)) throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
    return serviceView(view, kind.targetVersion)
  }
  if (kind.actionId === 'user_purge') {
    const view = await db.prepare(`SELECT a.id, a.target_id AS userId, a.expires_at AS expiresAt,
      a.approved_at AS approvedAt, u.username, g.client_id AS client
      FROM mcp_approvals a JOIN mcp_grants g ON g.id=a.grant_id JOIN users u ON u.id=a.target_id
      WHERE a.id=? AND g.admin_id=? AND a.action_id='user_purge' AND a.consumed_at IS NULL`)
      .bind(approvalId, adminId).first()
    if (!view) throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
    return { ...view, actionId: 'user_purge' }
  }
  const view = await db.prepare(`SELECT a.id, a.action_id AS actionId, a.target_id AS targetId,
    a.target_version AS targetVersion, a.expires_at AS expiresAt, a.approved_at AS approvedAt, g.client_id AS client
    FROM mcp_approvals a JOIN mcp_grants g ON g.id=a.grant_id
    WHERE a.id=? AND g.admin_id=? AND a.action_id=? AND a.consumed_at IS NULL`)
    .bind(approvalId, adminId, kind.actionId).first<{
      id: string; actionId: string; targetId: string; targetVersion: string; expiresAt: number; approvedAt: number | null; client: string
    }>()
  if (!view) throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
  if (siteApprovalActions.has(kind.actionId)) {
    const row = await db.prepare('SELECT snapshot_json FROM mcp_approvals WHERE id=?')
      .bind(approvalId).first<{ snapshot_json: string | null }>()
    if (!row?.snapshot_json) throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
    const { parameters, impact } = JSON.parse(row.snapshot_json) as { parameters: unknown; impact: string }
    return { ...view, parameters, impact }
  }
  if (kind.actionId === broadcastActionId) {
    const row = await db.prepare('SELECT snapshot_json FROM mcp_approvals WHERE id=?')
      .bind(approvalId).first<{ snapshot_json: string | null }>()
    const { targetVersion: _, ...safeView } = view
    return { ...safeView, ...JSON.parse(row?.snapshot_json ?? '{}') }
  }
  if (isDomainApproval(kind.actionId)) {
    const row = await db.prepare('SELECT snapshot_json FROM mcp_approvals WHERE id=?')
      .bind(approvalId).first<{ snapshot_json: string | null }>()
    const { targetVersion: _, ...safeView } = view
    return { ...safeView, targets: JSON.parse(row?.snapshot_json ?? '[]') }
  }
  if (kind.actionId === invitePurgeActionId) {
    const { targetVersion: _, ...safeView } = view
    return safeView
  }
  if (kind.actionId === clientAppDeleteActionId) {
    const { targetVersion: _, ...safeView } = view
    return { ...safeView, impact: '删除该客户端安装链接，用户端随即不再展示' }
  }
  if (kind.actionId === 'plan_definitions_delete_permanent') {
    const plan = await db.prepare('SELECT name FROM plan_definitions WHERE id=? AND version=?')
      .bind(view.targetId, Number(view.targetVersion)).first<{ name: string }>()
    if (!plan) throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
    return {
      id: view.id, actionId: view.actionId, planId: view.targetId, planName: plan.name,
      version: Number(view.targetVersion), expiresAt: view.expiresAt, approvedAt: view.approvedAt, client: view.client,
    }
  }
  if (kind.actionId === 'user_plans_batch_revoke') {
    const column = await db.prepare("SELECT 1 FROM pragma_table_info('mcp_approvals') WHERE name='snapshot_json'").first()
    const row = column ? await db.prepare('SELECT snapshot_json FROM mcp_approvals WHERE id=?')
      .bind(approvalId).first<{ snapshot_json: string | null }>() : null
    const snapshot = row?.snapshot_json ? JSON.parse(row.snapshot_json) as { id: string; version: number; userId: string; status: string }[] : []
    return {
      id: view.id, actionId: view.actionId, count: snapshot.length,
      sample: snapshot.slice(0, 20), impact: '撤销实例、订阅凭据和共享成员访问',
      expiresAt: view.expiresAt, approvedAt: view.approvedAt, client: view.client,
    }
  }
  if (kind.actionId === 'catalog_sources_delete' || kind.actionId === 'catalog_sources_confirm_sync_create' || kind.actionId === 'compile_jobs_batch_create') {
    return readCatalogApprovalView(env, approvalId, adminId)
  }
  throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
}

async function confirmServiceDisable(db: D1Database, approvalId: string, actor: { id: string; sessionVersion: number }) {
  const now = Date.now()
  const current = await db.prepare('SELECT target_version, expires_at, approved_at, consumed_at FROM mcp_approvals WHERE id=? AND action_id=?')
    .bind(approvalId, serviceActionId).first<{ target_version: string; expires_at: number; approved_at: number | null; consumed_at: number | null }>()
  if (!current || current.consumed_at !== null || current.approved_at !== null || current.expires_at <= now) {
    throw apiError(409, 'APPROVAL_EXPIRED', '审批已失效，请重新预览')
  }
  if (!sameSnapshot(await serviceSnapshot(db), current.target_version)) {
    throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
  }
  const result = await db.prepare(`UPDATE mcp_approvals SET approved_at=?, approved_by=?
    WHERE id=? AND action_id=? AND approved_at IS NULL AND consumed_at IS NULL AND expires_at>?
    AND target_version=? AND ${grantStillValid}
    AND EXISTS (SELECT 1 FROM json_each((SELECT permissions FROM mcp_grants WHERE id=mcp_approvals.grant_id)) WHERE value=?)`)
    .bind(now, actor.id, approvalId, serviceActionId, now, current.target_version, actor.id, actor.sessionVersion, now, agentServicePermission).run()
  if (!result.meta.changes) throw apiError(409, 'APPROVAL_EXPIRED', '审批已失效，请重新预览')
}

export async function decideAgentApproval(env: Env, actor: { id: string; sessionVersion: number }, approvalId: string) {
  const now = Date.now()
  const db = env.DB
  const kind = await db.prepare(`SELECT a.action_id AS actionId FROM mcp_approvals a
    JOIN mcp_grants g ON g.id=a.grant_id WHERE a.id=? AND g.admin_id=?`).bind(approvalId, actor.id).first<{ actionId: string }>()
  if (!kind) throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
  if (kind.actionId === serviceActionId) {
    await confirmServiceDisable(db, approvalId, actor)
    return { ok: true as const }
  }
  if (kind.actionId === 'user_purge') {
    const result = await db.prepare(`UPDATE mcp_approvals SET approved_at=?,approved_by=?
      WHERE id=? AND action_id='user_purge' AND approved_at IS NULL AND consumed_at IS NULL AND expires_at>?
      AND EXISTS (SELECT 1 FROM mcp_grants g WHERE g.id=grant_id AND g.admin_id=? AND g.session_version=?
        AND g.revision=grant_revision AND g.revoked_at IS NULL AND g.paused_at IS NULL AND g.expires_at>?)
      AND EXISTS (SELECT 1 FROM users WHERE id=target_id AND role='user' AND updated_at=target_version AND deleted_at IS NOT NULL)
      AND EXISTS (SELECT 1 FROM system_settings WHERE key='mcp_enabled' AND value='true')`)
      .bind(now, actor.id, approvalId, now, actor.id, actor.sessionVersion, now).run()
    if (!result.meta.changes) throw apiError(409, 'APPROVAL_EXPIRED', '审批已失效，请重新预览')
    return { ok: true as const }
  }
  if (siteApprovalActions.has(kind.actionId)) {
    const result = await db.prepare(`UPDATE mcp_approvals SET approved_at=?,approved_by=?
      WHERE id=? AND action_id=? AND approved_at IS NULL AND consumed_at IS NULL AND expires_at>?
      AND ${grantStillValid}
      AND (action_id='system_domains_retire_create' OR EXISTS (
        SELECT 1 FROM site_settings WHERE id='default' AND CAST(version AS TEXT)=target_version
      ))`).bind(now, actor.id, approvalId, kind.actionId, now, actor.id, actor.sessionVersion, now).run()
    if (!result.meta.changes) throw apiError(409, 'APPROVAL_EXPIRED', '审批已失效，请重新预览')
    return { ok: true as const }
  }
  if (kind.actionId === broadcastActionId) {
    await confirmBroadcast(db, approvalId, actor)
    return { ok: true as const }
  }
  if (isDomainApproval(kind.actionId)) {
    await confirmDomainApproval(db, approvalId, kind.actionId, actor)
    return { ok: true as const }
  }
  if (kind.actionId === invitePurgeActionId) {
    await confirmInvitePurge(db, approvalId, actor)
    return { ok: true as const }
  }
  if (kind.actionId === clientAppDeleteActionId) {
    await confirmClientAppDelete(db, approvalId, actor)
    return { ok: true as const }
  }
  if (kind.actionId === 'plan_definitions_delete_permanent') {
    const current = await db.prepare(`SELECT target_id, target_version, expires_at, approved_at, consumed_at FROM mcp_approvals WHERE id=?`)
      .bind(approvalId).first<{ target_id: string; target_version: string; expires_at: number; approved_at: number | null; consumed_at: number | null }>()
    if (!current || current.consumed_at !== null || current.approved_at !== null || current.expires_at <= now) {
      throw apiError(409, 'APPROVAL_EXPIRED', '审批已失效，请重新预览')
    }
    const plan = await db.prepare(`SELECT version,
      EXISTS (SELECT 1 FROM user_plans WHERE plan_id=p.id) AS has_instances,
      EXISTS (SELECT 1 FROM redeem_codes WHERE plan_id=p.id) AS has_codes,
      EXISTS (SELECT 1 FROM p5_plan_snapshots WHERE plan_id=p.id) AS has_snapshots
      FROM plan_definitions p WHERE p.id=?`).bind(current.target_id).first<{
        version: number; has_instances: number; has_codes: number; has_snapshots: number
      }>()
    if (!plan || String(plan.version) !== current.target_version || plan.has_instances || plan.has_codes || plan.has_snapshots) {
      throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
    }
    const result = await db.prepare(`UPDATE mcp_approvals SET approved_at=?,approved_by=?
      WHERE id=? AND action_id='plan_definitions_delete_permanent' AND approved_at IS NULL AND consumed_at IS NULL AND expires_at>?
      AND ${grantStillValid}
      AND EXISTS (SELECT 1 FROM plan_definitions p WHERE p.id=target_id AND CAST(p.version AS TEXT)=target_version
        AND NOT EXISTS (SELECT 1 FROM user_plans WHERE plan_id=p.id)
        AND NOT EXISTS (SELECT 1 FROM redeem_codes WHERE plan_id=p.id)
        AND NOT EXISTS (SELECT 1 FROM p5_plan_snapshots WHERE plan_id=p.id))`)
      .bind(now, actor.id, approvalId, now, actor.id, actor.sessionVersion, now).run()
    if (!result.meta.changes) throw apiError(409, 'APPROVAL_EXPIRED', '审批已失效，请重新预览')
    return { ok: true as const }
  }
  if (kind.actionId === 'user_plans_batch_revoke') {
    const column = await db.prepare("SELECT 1 FROM pragma_table_info('mcp_approvals') WHERE name='snapshot_json'").first()
    const current = column ? await db.prepare(`SELECT snapshot_json, expires_at, approved_at, consumed_at FROM mcp_approvals WHERE id=?`)
      .bind(approvalId).first<{ snapshot_json: string | null; expires_at: number; approved_at: number | null; consumed_at: number | null }>() : null
    if (!current?.snapshot_json || current.consumed_at !== null || current.approved_at !== null || current.expires_at <= now) {
      throw apiError(409, 'APPROVAL_EXPIRED', '审批已失效，请重新预览')
    }
    const snapshot = JSON.parse(current.snapshot_json) as { id: string; version: number; userId: string; status: string }[]
    const live = await db.prepare(`SELECT id, version, user_id AS userId, status FROM user_plans
      WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`).bind(JSON.stringify(snapshot.map(item => item.id))).all()
    if (JSON.stringify(live.results) !== JSON.stringify(snapshot)) {
      throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
    }
    const result = await db.prepare(`UPDATE mcp_approvals SET approved_at=?,approved_by=?
      WHERE id=? AND action_id='user_plans_batch_revoke' AND approved_at IS NULL AND consumed_at IS NULL AND expires_at>?
      AND ${grantStillValid}`).bind(now, actor.id, approvalId, now, actor.id, actor.sessionVersion, now).run()
    if (!result.meta.changes) throw apiError(409, 'APPROVAL_EXPIRED', '审批已失效，请重新预览')
    return { ok: true as const }
  }
  if (kind.actionId === 'catalog_sources_delete' || kind.actionId === 'catalog_sources_confirm_sync_create' || kind.actionId === 'compile_jobs_batch_create') {
    await confirmCatalogApproval(env, approvalId, actor)
    return { ok: true as const }
  }
  throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
}
