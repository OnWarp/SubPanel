import { safeRedirectTarget } from '../site/redirect.js'
import { clientMatchesIssuer } from './clients.js'
import { Hono, type Context } from 'hono'
import { html } from 'hono/html'
import { z } from 'zod'
import { findAccountUserById } from '../accounts/repository.js'
import { resolveSessionUser } from '../accounts/auth.js'
import type { AppEnv } from '../app-env.js'
import { getSetting } from '../db/settings-repository.js'
import type { AdminAction } from '../admin/actions/registry.js'
import { requireInBatch } from '../plans/service.js'

export const mcpEnabledKey = 'mcp_enabled'
const accessLifetime = 300
const grantLifetime = 30 * 24 * 60 * 60 * 1000
const tokenPattern = /^[a-f0-9]{64}$/

export type McpClient = { id: string; name: string; redirectUris: readonly string[] }

export type Grant = {
  id: string
  admin_id: string
  session_version: number
  client_id: string
  resource: string
  permissions: string
  resource_scope: string
  expires_at: number
  paused_at: number | null
  revoked_at: number | null
  revision: number
}

function redirectToClient(c: Context<AppEnv>, client: McpClient, redirect: URL) {
  const allowedHosts = client.redirectUris.flatMap((uri) => {
    try {
      return [new URL(uri).hostname]
    } catch {
      return []
    }
  })
  if (!safeRedirectTarget(redirect.toString(), allowedHosts)) return c.json({ error: 'invalid_request' }, 400)
  return c.redirect(redirect.toString(), 303)
}

const bytesToHex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
const sha256 = async (value: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
export const tokenDigest = async (value: string) => bytesToHex(await sha256(value))
const secret = () => bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
const pkceChallenge = async (value: string) => btoa(String.fromCharCode(...await sha256(value)))
  .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')

export async function mcpIsEnabled(db: D1Database) {
  return await getSetting(db, mcpEnabledKey) === 'true'
}

export function mcpIssuer(c: Context<AppEnv>) {
  const request = new URL(c.req.url)
  if (c.env.MCP_PUBLIC_ORIGIN) {
    const configured = new URL(c.env.MCP_PUBLIC_ORIGIN)
    return configured.protocol === 'https:' && configured.origin === request.origin ? request.origin : null
  }
  return ['localhost', '127.0.0.1'].includes(request.hostname) ? request.origin : null
}

export async function activeAdmin(env: Env, grant: Grant, resource: string) {
  if (grant.resource !== resource || grant.paused_at !== null || grant.revoked_at !== null || grant.expires_at <= Date.now()) return null
  if (!await mcpIsEnabled(env.DB)) return null
  const admin = await findAccountUserById(env, grant.admin_id)
  if (!admin?.enabled || admin.deletedAt || admin.role !== 'admin' || admin.sessionVersion !== grant.session_version) return null
  return { id: admin.id, username: admin.username, role: 'admin' as const, sessionVersion: admin.sessionVersion }
}

export async function readAccessGrant(db: D1Database, authorization: string | undefined) {
  const candidate = /^Bearer ([a-f0-9]{64})$/i.exec(authorization ?? '')?.[1]
  if (!candidate) return null
  return db.prepare(`SELECT g.* FROM mcp_tokens t JOIN mcp_grants g ON g.id=t.grant_id
    WHERE t.digest=? AND t.kind='access' AND t.expires_at>? AND t.consumed_at IS NULL`)
    .bind(await tokenDigest(candidate), Date.now()).first<Grant>()
}

async function form(c: Context<AppEnv>) {
  if (!c.req.header('Content-Type')?.toLowerCase().startsWith('application/x-www-form-urlencoded')) return null
  const reader = c.req.raw.body?.pipeThrough(new TextDecoderStream()).getReader()
  if (!reader) return null
  let body = ''
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) break
    body += chunk.value
    if (body.length > 8192) {
      await reader.cancel()
      return null
    }
  }
  const params = new URLSearchParams(body)
  const data = Object.fromEntries(params)
  return Object.keys(data).length === [...params].length ? data : null
}

export function createOAuthRoutes(clients: readonly McpClient[], registry: ReadonlyMap<string, AdminAction>) {
  const actions = [...registry.values()]
  const mcpPermissions = [...new Set(actions.map(action => action.permission))].sort()
  const authorizationInput = z.object({
    response_type: z.literal('code'),
    client_id: z.string().max(128),
    redirect_uri: z.string().max(2048),
    code_challenge_method: z.literal('S256'),
    code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    resource: z.string().max(2048),
    state: z.string().max(1024).optional(),
    scope: z.string().max(Math.max(128, mcpPermissions.join(' ').length)).optional(),
  })
  const routes = new Hono<AppEnv>()
  routes.use('/.well-known/*', async (c, next) => {
    await next()
    c.header('Cache-Control', 'no-store')
  })
  routes.use('/oauth/*', async (c, next) => {
    await next()
    c.header('Cache-Control', 'no-store')
    // Keep Origin on the consent POST without sending a referrer to the client callback.
    c.header('Referrer-Policy', 'same-origin')
    c.header('X-Frame-Options', 'DENY')
  })

  routes.get('/.well-known/oauth-protected-resource/mcp', c => {
    const issuer = mcpIssuer(c)
    if (!issuer) return c.json({ error: 'invalid_target' }, 404)
    return c.json({ resource: issuer + '/mcp', authorization_servers: [issuer], scopes_supported: mcpPermissions, bearer_methods_supported: ['header'] })
  })
  routes.get('/.well-known/oauth-authorization-server', c => {
    const issuer = mcpIssuer(c)
    if (!issuer) return c.json({ error: 'invalid_target' }, 404)
    return c.json({
      issuer, authorization_endpoint: issuer + '/oauth/authorize', token_endpoint: issuer + '/oauth/token',
      response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: mcpPermissions,
    })
  })

  routes.on(['GET', 'POST'], '/oauth/authorize', async c => {
    const issuer = mcpIssuer(c)
    if (!issuer || !await mcpIsEnabled(c.env.DB)) return c.json({ error: 'access_denied' }, 403)
    const isPost = c.req.method === 'POST'
    if (isPost && c.req.header('Origin') !== issuer) return c.json({ error: 'access_denied' }, 403)
    const query = new URL(c.req.url).searchParams
    const raw = isPost ? await form(c) : Object.keys(Object.fromEntries(query)).length === [...query].length ? Object.fromEntries(query) : null
    const parsed = authorizationInput.safeParse(raw)
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400)
    const input = parsed.data
    const requestedScopes = [...new Set((input.scope ?? 'users.read').split(' '))]
    const scopes = z.array(z.enum(mcpPermissions)).nonempty().safeParse(requestedScopes)
    if (!scopes.success) return c.json({ error: 'invalid_scope' }, 400)
    const readScopes = scopes.data.filter(scope => !actions.some(action => action.permission === scope && action.risk !== 'read'))
    const client = clients.find(entry => entry.id === input.client_id && clientMatchesIssuer(entry, issuer) && entry.redirectUris.includes(input.redirect_uri))
    if (!client || input.resource !== issuer + '/mcp') return c.json({ error: 'invalid_request' }, 400)
    const redirect = new URL(input.redirect_uri)
    if (input.state !== undefined) redirect.searchParams.set('state', input.state)
    const admin = await resolveSessionUser(c)
    if (admin?.role !== 'admin') {
      return c.html(html`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Agent 授权</title>
        <p>请在面板登录管理员账号，然后重新打开授权页面</p><a href="/">打开面板</a></html>`, 401)
    }

    if (!isPost) {
      return c.html(html`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Agent 授权</title>
        <h1>Agent 授权</h1><p>${client.name} 请求以下权限，有效期为 30 天</p>
        <ul>${actions.filter(action => scopes.data.includes(action.permission)).map(action =>
          html`<li>${action.title}${action.risk === 'high' ? '（高影响，执行前需要审批）' : ''}</li>`)}</ul>
        <p>授权管理员为 ${admin.username}</p>
        <form method="post" action="/oauth/authorize">
          ${Object.entries(input).map(([name, value]) => html`<input type="hidden" name="${name}" value="${value}">`)}
          ${readScopes.length ? html`<button name="consent" value="allow">同意只读授权</button>` : ''}
          <button name="consent" value="allow_requested">同意所列权限</button>
          <button name="consent" value="deny">拒绝</button>
        </form></html>`)
    }
    const grantedScopes = raw?.consent === 'allow_requested' ? scopes.data
      : raw?.consent === 'allow' ? readScopes : []
    if (!grantedScopes.length) {
      redirect.searchParams.set('error', 'access_denied')
      return redirectToClient(c, client, redirect)
    }

    const code = secret()
    const grantId = crypto.randomUUID()
    const now = Date.now()
    const { DB: db } = c.env
    await db.batch([
      db.prepare(`INSERT INTO mcp_grants
        (id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
        VALUES (?,?,?,?,?,?,?,?,?)`)
        .bind(grantId, admin.id, admin.sessionVersion, client.id, input.resource, JSON.stringify(grantedScopes), '{"users":"all"}', now + grantLifetime, now),
      db.prepare(`INSERT INTO mcp_authorization_codes (digest,grant_id,redirect_uri,code_challenge,expires_at)
        VALUES (?,?,?,?,?)`).bind(await tokenDigest(code), grantId, input.redirect_uri, input.code_challenge, now + 120_000),
    ])
    redirect.searchParams.set('code', code)
    return redirectToClient(c, client, redirect)
  })

  routes.post('/oauth/token', async c => {
    const issuer = mcpIssuer(c)
    if (!issuer) return c.json({ error: 'invalid_target' }, 400)
    const { DB: db } = c.env
    const raw = await form(c)
    if (!raw) return c.json({ error: 'invalid_request' }, 400)
    const resource = issuer + '/mcp'
    if (raw.resource !== undefined && raw.resource !== resource) return c.json({ error: 'invalid_target' }, 400)
    const client = clients.find(entry => entry.id === raw.client_id && clientMatchesIssuer(entry, issuer))
    if (!client) return c.json({ error: 'invalid_client' }, 400)
    const isRefresh = raw.grant_type === 'refresh_token'
    if (!isRefresh && raw.grant_type !== 'authorization_code') return c.json({ error: 'unsupported_grant_type' }, 400)
    const value = isRefresh ? raw.refresh_token : raw.code
    if (!value || !tokenPattern.test(value)) return c.json({ error: 'invalid_grant' }, 400)
    const digest = await tokenDigest(value)
    const now = Date.now()
    const table = isRefresh ? 'mcp_tokens' : 'mcp_authorization_codes'
    const kind = isRefresh ? "AND x.kind='refresh'" : ''
    const extraFields = isRefresh ? '' : ',x.redirect_uri,x.code_challenge'
    const grant = await db.prepare(`SELECT g.*,x.expires_at AS credential_expiry,x.consumed_at ${extraFields}
      FROM ${table} x JOIN mcp_grants g ON g.id=x.grant_id WHERE x.digest=? AND g.client_id=? ${kind}`)
      .bind(digest, client.id).first<Grant & { credential_expiry: number; consumed_at: number | null; redirect_uri?: string; code_challenge?: string }>()
    if (!grant || grant.resource !== resource) return c.json({ error: 'invalid_grant' }, 400)
    if (isRefresh && grant.consumed_at !== null) {
      await db.prepare('UPDATE mcp_grants SET revoked_at=?,revision=revision+1 WHERE id=? AND revoked_at IS NULL').bind(now, grant.id).run()
      return c.json({ error: 'invalid_grant' }, 400)
    }
    if (grant.credential_expiry <= now || grant.consumed_at !== null || !await activeAdmin(c.env, grant, resource)) {
      return c.json({ error: 'invalid_grant' }, 400)
    }
    if (!isRefresh && (raw.redirect_uri !== grant.redirect_uri || !raw.code_verifier
      || !/^[A-Za-z0-9._~-]{43,128}$/.test(raw.code_verifier)
      || await pkceChallenge(raw.code_verifier) !== grant.code_challenge)) {
      return c.json({ error: 'invalid_grant' }, 400)
    }

    const access = secret()
    const refresh = secret()
    try {
      await db.batch([
        requireInBatch(db, `EXISTS (SELECT 1 FROM ${table} WHERE digest=? AND consumed_at IS NULL AND expires_at>?)
          AND EXISTS (SELECT 1 FROM mcp_grants WHERE id=? AND revision=? AND revoked_at IS NULL AND paused_at IS NULL AND expires_at>?)`,
        digest, now, grant.id, grant.revision, now),
        db.prepare(`UPDATE ${table} SET consumed_at=? WHERE digest=?`).bind(now, digest),
        db.prepare("INSERT INTO mcp_tokens (digest,grant_id,kind,expires_at) VALUES (?,?,'access',?),(?,?,'refresh',?)")
          .bind(await tokenDigest(access), grant.id, Math.min(grant.expires_at, now + accessLifetime * 1000),
            await tokenDigest(refresh), grant.id, grant.expires_at),
      ])
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('NOT NULL constraint failed: system_settings.value')) throw error
      if (isRefresh) {
        await db.prepare(`UPDATE mcp_grants SET revoked_at=?,revision=revision+1 WHERE id=? AND revoked_at IS NULL
          AND EXISTS (SELECT 1 FROM mcp_tokens WHERE digest=? AND consumed_at IS NOT NULL)`).bind(now, grant.id, digest).run()
      }
      return c.json({ error: 'invalid_grant' }, 400)
    }
    return c.json({ token_type: 'Bearer', access_token: access, expires_in: Math.min(accessLifetime, Math.floor((grant.expires_at - now) / 1000)), refresh_token: refresh, scope: (JSON.parse(grant.permissions) as string[]).join(' ') })
  })
  return routes
}
