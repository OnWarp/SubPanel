import { requestHost } from '../domains/host-gate.js'
import { siteApprovalActions } from '../site/admin-approval.js'
import { LOGO_MAX_BYTES } from '../site/asset-contract.js'
import { clientMatchesIssuer, registeredClients } from './clients.js'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { logAudit } from '../admin/audit.js'
import { adminActionRegistry as registry } from '../admin/actions/catalog.js'
import { findAccountUserById } from '../accounts/repository.js'
import { confirmCatalogApproval, readCatalogApprovalView } from '../catalog/admin-service.js'
import { activityRecorder } from '../activity/events.js'
import { limitPlanRequest } from '../plans/redeem-limits.js'
import { putSetting } from '../db/settings-repository.js'
import type { AppEnv } from '../app-env.js'
import { readJson } from '../platform/http.js'
import { apiError } from '../platform/api-error.js'
import { activeAdmin, createOAuthRoutes, mcpEnabledKey, mcpIsEnabled, mcpIssuer, readAccessGrant, type Grant, type McpClient } from './oauth.js'
import { serveMcp } from './transport.js'

// Populate after each registered client and exact callback pass the authorization flow.
const clients = registeredClients
const scopeSchema = z.strictObject({ users: z.union([z.literal('all'), z.array(z.string())]) })
const permissionsSchema = z.array(z.string())

export function createMcpRoutes(registrations: readonly McpClient[] = clients) {
  const routes = new Hono<AppEnv>()
  routes.route('/', createOAuthRoutes(registrations, registry))
  routes.use('/mcp', bodyLimit({ maxSize: Math.ceil(LOGO_MAX_BYTES / 3) * 4 + 32_768 }))
  routes.on(['POST', 'GET', 'DELETE'], '/mcp', async c => {
    c.header('Cache-Control', 'no-store')
    const issuer = mcpIssuer(c)
    if (!issuer) return c.json({ error: 'invalid_target' }, 404)
    const resource = issuer + '/mcp'
    const authorization = c.req.header('Authorization')
    const loadGrant = () => readAccessGrant(c.env.DB, authorization)
    const grant = await loadGrant()
    if (!grant || !registrations.some(client => client.id === grant.client_id && clientMatchesIssuer(client, issuer)) || !await activeAdmin(c.env, grant, resource)) {
      c.header('WWW-Authenticate', `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource/mcp"${authorization ? ', error="invalid_token"' : ''}`)
      return c.json({ error: authorization ? 'invalid_token' : 'unauthorized' }, 401)
    }

    const readScope = (raw: string) => scopeSchema.parse(JSON.parse(raw)).users
    const readPermissions = (raw: string) => permissionsSchema.parse(JSON.parse(raw))
    const currentScope = readScope(grant.resource_scope)
    const currentPermissions = readPermissions(grant.permissions)
    const requestId = crypto.randomUUID()
    await c.env.DB.prepare('UPDATE mcp_grants SET last_used_at=? WHERE id=? AND revision=?')
      .bind(Date.now(), grant.id, grant.revision).run()
    return serveMcp(c.req.raw, registry, {
      canList: action => currentPermissions.includes(action.permission) && (currentScope === 'all' || currentScope.length > 0),
      executionPolicy: {
        loadIdentity: async () => {
          const latest = await loadGrant()
          if (!latest || latest.id !== grant.id || latest.revision !== grant.revision) return null
          const principal = await activeAdmin(c.env, latest, resource)
          return principal ? { env: c.env, principal, grantId: latest.id, grantRevision: latest.revision, recordActivity: activityRecorder(c), requestId, requestHost: () => requestHost(c), userScope: readScope(latest.resource_scope) } : null
        },
        allows: async (_, action) => currentPermissions.includes(action.permission),
        checkVersion: async (_, action) => {
          await limitPlanRequest(c.env.DB, `mcp_${action.id}`, grant.id, action.risk === 'read' ? 120 : 30)
        },
        audit: async ({ env, principal }, action) => {
          if (action.risk === 'read') {
            await logAudit(env.DB, principal.id, action.id, 'mcp_grant', grant.id, { clientId: grant.client_id, requestId, source: 'mcp' })
          }
        },
      },
    }, requestId)
  })
  return routes
}

export const mcpManagementRoutes = new Hono<AppEnv>()
mcpManagementRoutes.get('/system/agent', async c => {
  const issuer = mcpIssuer(c)
  const { DB: db } = c.env
  const rows = await db.prepare(`SELECT id,admin_id,client_id,permissions,resource_scope,last_used_at,expires_at,paused_at,revoked_at
    FROM mcp_grants ORDER BY created_at DESC LIMIT 100`).all<Pick<Grant,
      'id' | 'admin_id' | 'client_id' | 'permissions' | 'resource_scope' | 'expires_at' | 'paused_at' | 'revoked_at'> & { last_used_at: number | null }>()
  const connections = await Promise.all(rows.results.map(async row => ({
    id: row.id,
    administrator: (await findAccountUserById(c.env, row.admin_id))?.username ?? row.admin_id,
    client: clients.find(client => client.id === row.client_id)?.name ?? row.client_id,
    permissions: permissionsSchema.parse(JSON.parse(row.permissions)),
    scope: scopeSchema.parse(JSON.parse(row.resource_scope)).users,
    lastUsedAt: row.last_used_at,
    status: row.revoked_at !== null ? 'revoked' : row.expires_at <= Date.now() ? 'expired' : row.paused_at !== null ? 'paused' : 'active',
  })))
  return c.json({ enabled: await mcpIsEnabled(db), address: issuer ? issuer + '/mcp' : null, connections })
})
mcpManagementRoutes.put('/system/agent', async c => {
  const { enabled } = await readJson(c, z.strictObject({ enabled: z.boolean() }))
  if (enabled && !mcpIssuer(c)) throw apiError(400, 'INVALID_REQUEST', '请先配置 Agent 服务域名')
  await putSetting(c.env.DB, mcpEnabledKey, enabled)
  return c.json({ enabled })
})
mcpManagementRoutes.patch('/system/agent/:id', async c => {
  const input = await readJson(c, z.discriminatedUnion('action', [
    z.strictObject({ action: z.enum(['pause', 'revoke']) }),
    z.strictObject({ action: z.literal('restrict'), permissions: z.array(z.string()).max(10) }),
  ]))
  const { DB: db } = c.env
  const id = c.req.param('id')
  const row = await db.prepare('SELECT * FROM mcp_grants WHERE id=? AND revoked_at IS NULL').bind(id).first<Grant>()
  if (!row) throw apiError(404, 'OBJECT_NOT_FOUND', '连接不存在')
  const now = Date.now()
  if (input.action === 'restrict') {
    const current = permissionsSchema.parse(JSON.parse(row.permissions))
    if (input.permissions.some(permission => !current.includes(permission))) {
      throw apiError(400, 'VALIDATION_FAILED', '扩大权限时需要重新授权')
    }
    const result = await db.prepare('UPDATE mcp_grants SET permissions=?,revision=revision+1 WHERE id=? AND revision=?')
      .bind(JSON.stringify([...new Set(input.permissions)]), id, row.revision).run()
    if (!result.meta.changes) throw apiError(409, 'VERSION_CONFLICT', '连接已更新')
  } else {
    const column = input.action === 'pause' ? 'paused_at' : 'revoked_at'
    const result = await db.prepare(`UPDATE mcp_grants SET ${column}=?,revision=revision+1 WHERE id=? AND revision=?`)
      .bind(now, id, row.revision).run()
    if (!result.meta.changes) throw apiError(409, 'VERSION_CONFLICT', '连接已更新')
  }
  return c.json({ ok: true })
})

mcpManagementRoutes.get('/system/agent/approvals/:id', async c => {
  const db = c.env.DB
  const adminId = c.get('principal').id
  const approvalId = c.req.param('id')
  const kind = await db.prepare(`SELECT a.action_id AS actionId FROM mcp_approvals a
    JOIN mcp_grants g ON g.id=a.grant_id
    WHERE a.id=? AND g.admin_id=? AND a.consumed_at IS NULL`).bind(approvalId, adminId).first<{ actionId: string }>()
  if (!kind) throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
  if (kind.actionId === 'user_purge') {
    const view = await db.prepare(`SELECT a.id, a.target_id AS userId, a.expires_at AS expiresAt,
      a.approved_at AS approvedAt, u.username, g.client_id AS client
      FROM mcp_approvals a JOIN mcp_grants g ON g.id=a.grant_id JOIN users u ON u.id=a.target_id
      WHERE a.id=? AND g.admin_id=? AND a.action_id='user_purge' AND a.consumed_at IS NULL`)
      .bind(approvalId, adminId).first()
    if (!view) throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
    return c.json({ ...view, actionId: 'user_purge' })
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
    return c.json({ ...view, parameters, impact })
  }
  if (kind.actionId === 'plan_definitions_delete_permanent') {
    const plan = await db.prepare('SELECT name FROM plan_definitions WHERE id=? AND version=?')
      .bind(view.targetId, Number(view.targetVersion)).first<{ name: string }>()
    if (!plan) throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
    return c.json({
      id: view.id, actionId: view.actionId, planId: view.targetId, planName: plan.name,
      version: Number(view.targetVersion), expiresAt: view.expiresAt, approvedAt: view.approvedAt, client: view.client,
    })
  }
  if (kind.actionId === 'user_plans_batch_revoke') {
    const column = await db.prepare("SELECT 1 FROM pragma_table_info('mcp_approvals') WHERE name='snapshot_json'").first()
    const row = column ? await db.prepare('SELECT snapshot_json FROM mcp_approvals WHERE id=?')
      .bind(approvalId).first<{ snapshot_json: string | null }>() : null
    const snapshot = row?.snapshot_json ? JSON.parse(row.snapshot_json) as { id: string; version: number; userId: string; status: string }[] : []
    return c.json({
      id: view.id, actionId: view.actionId, count: snapshot.length,
      sample: snapshot.slice(0, 20), impact: '撤销实例、订阅凭据和共享成员访问',
      expiresAt: view.expiresAt, approvedAt: view.approvedAt, client: view.client,
    })
  }
  if (kind.actionId === 'catalog_sources_delete' || kind.actionId === 'catalog_sources_confirm_sync_create' || kind.actionId === 'compile_jobs_batch_create') {
    return c.json(await readCatalogApprovalView(c.env, approvalId, adminId))
  }
  throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
})

mcpManagementRoutes.post('/system/agent/approvals/:id', async c => {
  const actor = c.get('principal')
  const now = Date.now()
  const db = c.env.DB
  const approvalId = c.req.param('id')
  const kind = await db.prepare(`SELECT a.action_id AS actionId FROM mcp_approvals a
    JOIN mcp_grants g ON g.id=a.grant_id WHERE a.id=? AND g.admin_id=?`).bind(approvalId, actor.id).first<{ actionId: string }>()
  if (!kind) throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
  if (kind.actionId === 'user_purge') {
    const result = await db.prepare(`UPDATE mcp_approvals SET approved_at=?,approved_by=?
      WHERE id=? AND action_id='user_purge' AND approved_at IS NULL AND consumed_at IS NULL AND expires_at>?
      AND EXISTS (SELECT 1 FROM mcp_grants g WHERE g.id=grant_id AND g.admin_id=? AND g.session_version=?
        AND g.revision=grant_revision AND g.revoked_at IS NULL AND g.paused_at IS NULL AND g.expires_at>?)
      AND EXISTS (SELECT 1 FROM users WHERE id=target_id AND role='user' AND updated_at=target_version AND deleted_at IS NOT NULL)
      AND EXISTS (SELECT 1 FROM system_settings WHERE key='mcp_enabled' AND value='true')`)
      .bind(now, actor.id, approvalId, now, actor.id, actor.sessionVersion, now).run()
    if (!result.meta.changes) throw apiError(409, 'APPROVAL_EXPIRED', '审批已失效，请重新预览')
    return c.json({ ok: true })
  }
  const grantStillValid = `EXISTS (SELECT 1 FROM mcp_grants g WHERE g.id=mcp_approvals.grant_id AND g.admin_id=? AND g.session_version=?
    AND g.revision=mcp_approvals.grant_revision AND g.revoked_at IS NULL AND g.paused_at IS NULL AND g.expires_at>?)
    AND EXISTS (SELECT 1 FROM system_settings WHERE key='mcp_enabled' AND value='true')`
  if (siteApprovalActions.has(kind.actionId)) {
    const result = await db.prepare(`UPDATE mcp_approvals SET approved_at=?,approved_by=?
      WHERE id=? AND action_id=? AND approved_at IS NULL AND consumed_at IS NULL AND expires_at>?
      AND ${grantStillValid}
      AND (action_id='system_domains_retire_create' OR EXISTS (
        SELECT 1 FROM site_settings WHERE id='default' AND CAST(version AS TEXT)=target_version
      ))`).bind(now, actor.id, approvalId, kind.actionId, now, actor.id, actor.sessionVersion, now).run()
    if (!result.meta.changes) throw apiError(409, 'APPROVAL_EXPIRED', '审批已失效，请重新预览')
    return c.json({ ok: true })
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
    return c.json({ ok: true })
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
    return c.json({ ok: true })
  }
  if (kind.actionId === 'catalog_sources_delete' || kind.actionId === 'catalog_sources_confirm_sync_create' || kind.actionId === 'compile_jobs_batch_create') {
    await confirmCatalogApproval(c.env, approvalId, actor)
    return c.json({ ok: true })
  }
  throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
})
