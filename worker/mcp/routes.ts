
import { requestHost } from '../domains/host-gate.js'
import { LOGO_MAX_BYTES } from '../site/asset-contract.js'
import { executeWebAction } from '../admin/actions/web.js'
import { clientMatchesIssuer, registeredClients } from './clients.js'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { logAudit } from '../admin/audit.js'
import { adminActionRegistry as registry } from '../admin/actions/catalog.js'
import { activityRecorder } from '../activity/events.js'
import { limitPlanRequest } from '../plans/redeem-limits.js'
import type { AppEnv } from '../app-env.js'
import { readJson } from '../platform/http.js'
import { activeAdmin, createOAuthRoutes, mcpIssuer, readAccessGrant, type McpClient } from './oauth.js'
import { agentApprovalDecide, agentApprovalDetail, agentConnectionUpdate, agentConnectionsList, agentServiceUpdate } from './admin-actions.js'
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

const serviceBody = z.strictObject({ enabled: z.boolean() })
const connectionBody = z.discriminatedUnion('action', [
  z.strictObject({ action: z.enum(['pause', 'revoke']) }),
  z.strictObject({ action: z.literal('restrict'), permissions: z.array(z.string()).max(10) }),
])

export const mcpManagementRoutes = new Hono<AppEnv>()
mcpManagementRoutes.get('/system/agent', async c => {
  const result = await executeWebAction(c, agentConnectionsList, {})
  const issuer = mcpIssuer(c)
  return c.json({ enabled: result.enabled, address: issuer ? issuer + '/mcp' : null, connections: result.connections })
})
mcpManagementRoutes.put('/system/agent', async c => {
  const { enabled } = await readJson(c, serviceBody)
  const result = await executeWebAction(c, agentServiceUpdate, { enabled, issuer: mcpIssuer(c) })
  return c.json({ enabled: result.enabled })
})
mcpManagementRoutes.patch('/system/agent/:id', async c => {
  const input = await readJson(c, connectionBody)
  return c.json(await executeWebAction(c, agentConnectionUpdate, { id: c.req.param('id'), ...input }))
})
mcpManagementRoutes.get('/system/agent/approvals/:id', async c =>
  c.json(await executeWebAction(c, agentApprovalDetail, { id: c.req.param('id') })))
mcpManagementRoutes.post('/system/agent/approvals/:id', async c =>
  c.json(await executeWebAction(c, agentApprovalDecide, { id: c.req.param('id') })))
