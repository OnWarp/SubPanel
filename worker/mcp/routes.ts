import { clientMatchesIssuer, registeredClients } from './clients.js'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { logAudit } from '../admin/audit.js'
import { adminActionRegistry as registry } from '../admin/actions/catalog.js'
import { findAccountUserById } from '../accounts/repository.js'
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
  routes.route('/', createOAuthRoutes(registrations))
  routes.use('/mcp', bodyLimit({ maxSize: 32_768 }))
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
          return principal ? { env: c.env, principal, grantId: latest.id, grantRevision: latest.revision, recordActivity: activityRecorder(c), requestId, userScope: readScope(latest.resource_scope) } : null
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
  const view = await c.env.DB.prepare(`SELECT a.id, a.target_id AS userId, a.expires_at AS expiresAt,
    a.approved_at AS approvedAt, u.username, g.client_id AS client
    FROM mcp_approvals a JOIN mcp_grants g ON g.id=a.grant_id JOIN users u ON u.id=a.target_id
    WHERE a.id=? AND g.admin_id=? AND a.action_id='user_purge' AND a.consumed_at IS NULL`)
    .bind(c.req.param('id'), c.get('principal').id).first()
  if (!view) throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
  return c.json(view)
})

mcpManagementRoutes.post('/system/agent/approvals/:id', async c => {
  const actor = c.get('principal')
  const now = Date.now()
  const result = await c.env.DB.prepare(`UPDATE mcp_approvals SET approved_at=?,approved_by=?
    WHERE id=? AND action_id='user_purge' AND approved_at IS NULL AND consumed_at IS NULL AND expires_at>?
    AND EXISTS (SELECT 1 FROM mcp_grants g WHERE g.id=grant_id AND g.admin_id=? AND g.session_version=?
      AND g.revision=grant_revision AND g.revoked_at IS NULL AND g.paused_at IS NULL AND g.expires_at>?)
    AND EXISTS (SELECT 1 FROM users WHERE id=target_id AND role='user' AND updated_at=target_version AND deleted_at IS NOT NULL)
    AND EXISTS (SELECT 1 FROM system_settings WHERE key='mcp_enabled' AND value='true')`)
    .bind(now, actor.id, c.req.param('id'), now, actor.id, actor.sessionVersion, now).run()
  if (!result.meta.changes) throw apiError(409, 'APPROVAL_EXPIRED', '审批已失效，请重新预览')
  return c.json({ ok: true })
})
