import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import migration from '../../../migrations/0050_mcp_admin.sql?raw'
import { tokenDigest } from '../../../worker/mcp/oauth'
import { splitSqlStatements } from './d1'
import { jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

const db = env.DB
const origin = 'http://127.0.0.1:49158'
const resource = `${origin}/mcp`
const grant = 'stage3-agent'
const access = 'd'.repeat(64)
const permissions = [
  'mcp.connections.read', 'mcp.connections.write', 'mcp.service.update',
  'mcp.approvals.read', 'mcp.approvals.decide', 'audit.logs.read',
  'system.user_settings.read', 'system.user_settings.write',
]

const adminApi = (cookie: string, path: string, body?: unknown, method = 'GET') => exports.default.fetch(TEST_ORIGIN + '/api/admin' + path,
  withCookie(cookie, body === undefined && method === 'GET'
    ? { method }
    : jsonRequest(body ?? {}, { method })))
const localApi = (cookie: string, path: string, body?: unknown, method = 'GET') => exports.default.fetch(origin + '/api/admin' + path,
  withCookie(cookie, body === undefined && method === 'GET'
    ? { method, headers: { origin } }
    : jsonRequest(body ?? {}, { method, headers: { origin } })))
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const response = await exports.default.fetch(resource, {
    method: 'POST',
    headers: { authorization: `Bearer ${access}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const body = await response.json<{ result?: { structuredContent?: Record<string, unknown>; isError?: boolean; content?: { text: string }[] } }>()
  return { status: response.status, result: body.result }
}

beforeEach(async () => {
  await setupContractedPlansAdmin()
  const ready = await db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='mcp_grants'").first()
  if (!ready) await db.batch(splitSqlStatements(migration).map(sql => db.prepare(sql)))
  await db.batch([
    db.prepare('DELETE FROM mcp_tokens'),
    db.prepare('DELETE FROM mcp_authorization_codes'),
    db.prepare('DELETE FROM mcp_approvals'),
    db.prepare('DELETE FROM mcp_idempotency'),
    db.prepare('DELETE FROM mcp_cleanup_jobs'),
    db.prepare('DELETE FROM mcp_grants'),
    db.prepare("DELETE FROM system_settings WHERE key = 'mcp_enabled'"),
    db.prepare("DELETE FROM audit_logs WHERE action IN ('agent_connection_update','agent_service_update','agent_approval_decide','put.system.user-settings')"),
  ])
  const now = Date.now()
  await db.prepare("INSERT INTO system_settings(key,value,updated_at) VALUES ('mcp_enabled','true',?)")
    .bind(new Date(now).toISOString()).run()
  await db.prepare(`INSERT INTO mcp_grants (id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
    SELECT ?, id, session_version, 'subpanel-sdk-local', ?, ?, '{"users":"all"}', ?, ? FROM users WHERE role='admin'`)
    .bind(grant, resource, JSON.stringify(permissions), now + 300_000, now).run()
  await db.prepare('INSERT INTO mcp_tokens(digest,grant_id,kind,expires_at) VALUES (?,?,?,?)')
    .bind(await tokenDigest(access), grant, 'access', now + 300_000).run()
})

it('keeps the agent panel responses and records one web audit', async () => {
  const cookie = await login()
  const listed = await localApi(cookie, '/system/agent')
  expect(listed.status).toBe(200)
  const body = await listed.json<{ enabled: boolean; address: string; connections: { id: string; client: string; status: string }[] }>()
  expect(body).toEqual({
    enabled: true,
    address: resource,
    connections: [expect.objectContaining({ id: grant, client: 'MCP SDK 本地测试', status: 'active' })],
  })
  expect(await (await adminApi(cookie, '/system/agent')).json()).toMatchObject({ enabled: true, address: null })

  const paused = await adminApi(cookie, `/system/agent/${grant}`, { action: 'pause' }, 'PATCH')
  expect(paused.status).toBe(200)
  expect(await paused.json()).toEqual({ ok: true })
  const audits = await db.prepare("SELECT json_extract(detail,'$.source') AS source FROM audit_logs WHERE action='agent_connection_update'").all()
  expect(audits.results).toEqual([{ source: 'web' }])

  await db.prepare('UPDATE mcp_grants SET paused_at=NULL, revision=revision+1 WHERE id=?').bind(grant).run()
  const expanded = await adminApi(cookie, `/system/agent/${grant}`, { action: 'restrict', permissions: ['mcp.connections.read', 'not.granted'] }, 'PATCH')
  expect(expanded.status).toBe(400)
  expect(await expanded.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED', message: '扩大权限时需要重新授权' } })

  const disabled = await adminApi(cookie, '/system/agent', { enabled: false }, 'PUT')
  expect(disabled.status).toBe(200)
  expect(await disabled.json()).toEqual({ enabled: false })
  const enabled = await localApi(cookie, '/system/agent', { enabled: true }, 'PUT')
  expect(enabled.status).toBe(200)
  expect(await enabled.json()).toEqual({ enabled: true })
  const serviceAudits = await db.prepare("SELECT json_extract(detail,'$.source') AS source FROM audit_logs WHERE action='agent_service_update'").all()
  expect(serviceAudits.results).toEqual([{ source: 'web' }, { source: 'web' }])
})

it('requires panel approval to close access and refuses expansion, self-approval and reopening', async () => {
  const cookie = await login()
  const preview = await call('agent_service_update', { enabled: false, confirmed: true })
  expect(preview.status).toBe(200)
  expect(preview.result?.isError).toBe(true)
  expect(preview.result?.content?.[0].text).toContain('VALIDATION_FAILED')

  const offered = await call('agent_service_update', { enabled: false })
  expect(offered.result?.structuredContent).toMatchObject({
    state: 'approval_required', enabled: false, affectedConnections: 1, approvalUrl: expect.stringContaining('/system/agent?approval='),
  })
  const approvalId = String(offered.result?.structuredContent?.approvalId)
  expect((await db.prepare("SELECT value FROM system_settings WHERE key='mcp_enabled'").first<{ value: string }>())?.value).toBe('true')
  const early = await call('agent_service_update', { enabled: false, approvalId })
  expect(early.result?.content?.[0].text).toContain('APPROVAL_EXPIRED')

  await db.prepare(`INSERT INTO mcp_grants (id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
    SELECT 'extra-agent', id, session_version, 'subpanel-sdk-local', ?, '[]', '{"users":"all"}', ?, ? FROM users WHERE role='admin'`)
    .bind(resource, Date.now() + 300_000, Date.now()).run()
  const stale = await adminApi(cookie, `/system/agent/approvals/${approvalId}`, {}, 'POST')
  expect(stale.status).toBe(409)
  expect(await stale.json()).toMatchObject({ error: { code: 'VERSION_CONFLICT' } })
  await db.prepare("DELETE FROM mcp_grants WHERE id='extra-agent'").run()

  const fresh = await call('agent_service_update', { enabled: false })
  const freshId = String(fresh.result?.structuredContent?.approvalId)
  const view = await adminApi(cookie, `/system/agent/approvals/${freshId}`)
  expect(view.status).toBe(200)
  expect(await view.json()).toMatchObject({ actionId: 'agent_service_update', enabled: false, affectedConnections: 1 })
  const delegated = await call('agent_approval_decide', { id: freshId })
  expect(delegated.result?.content?.[0].text).toContain('FORBIDDEN')
  const approved = await adminApi(cookie, `/system/agent/approvals/${freshId}`, {}, 'POST')
  expect(approved.status).toBe(200)
  expect(await approved.json()).toEqual({ ok: true })
  const closed = await call('agent_service_update', { enabled: false, approvalId: freshId })
  expect(closed.result?.structuredContent).toEqual({ enabled: false })
  const replay = await call('agent_service_update', { enabled: false, approvalId: freshId })
  expect(replay.status).toBe(401)
  const audits = await db.prepare("SELECT json_extract(detail,'$.source') AS source FROM audit_logs WHERE action='agent_service_update' AND target_id='mcp_service'").all()
  expect(audits.results).toEqual([{ source: 'mcp' }])
  const decision = await db.prepare("SELECT json_extract(detail,'$.source') AS source FROM audit_logs WHERE action='agent_approval_decide'").all()
  expect(decision.results).toEqual([{ source: 'web' }])

  const reopened = await localApi(cookie, '/system/agent', { enabled: true }, 'PUT')
  expect(reopened.status).toBe(200)
  expect(await reopened.json()).toEqual({ enabled: true })
  const expanded = await call('agent_connection_update', { id: grant, action: 'restrict', permissions: ['mcp.connections.read', 'users.read'] })
  expect(expanded.result?.content?.[0].text).toContain('VALIDATION_FAILED')
  const held = await db.prepare('SELECT permissions FROM mcp_grants WHERE id=?').bind(grant).first<{ permissions: string }>()
  expect(JSON.parse(held?.permissions ?? '[]')).not.toContain('users.read')
  const narrowed = await call('agent_connection_update', { id: grant, action: 'restrict', permissions: ['mcp.connections.read'] })
  expect(narrowed.result?.structuredContent).toEqual({ ok: true })
  const narrowedAudit = await db.prepare(`SELECT json_extract(detail,'$.source') AS source
    FROM audit_logs WHERE action='agent_connection_update' AND target_id=?`).bind(grant).all()
  expect(narrowedAudit.results).toEqual([{ source: 'mcp' }])
})

it('pages audit logs safely and keeps the web log response', async () => {
  const cookie = await login()
  const now = new Date().toISOString()
  await db.batch([
    db.prepare(`INSERT INTO audit_logs(id,actor_user_id,action,target_type,target_id,detail,created_at) VALUES (?,?,?,?,?,?,?)`)
      .bind('audit-secret', 'usr_1', 'secret.demo', 'system', null, JSON.stringify({ smtpPassword: 'plain-secret', source: 'web' }), now),
    db.prepare(`INSERT INTO audit_logs(id,actor_user_id,action,target_type,target_id,detail,created_at) VALUES (?,?,?,?,?,?,?)`)
      .bind('audit-older', 'usr_1', 'secret.demo', 'system', null, JSON.stringify({ note: 'older', source: 'mcp', grantId: grant }), '2000-01-01T00:00:00.000Z'),
  ])
  const web = await adminApi(cookie, '/audit-logs?action=secret.demo&page=1&pageSize=1')
  expect(web.status).toBe(200)
  const webBody = await web.json<{ logs: { id: string; detail: string }[]; total: number; page: number; pageSize: number; pagination: { pageCount: number } }>()
  expect(webBody.logs).toHaveLength(1)
  expect(webBody.logs[0].detail).toContain('plain-secret')
  expect(webBody).toMatchObject({ total: 2, page: 1, pageSize: 1, pagination: { page: 1, pageSize: 1, total: 2, pageCount: 2 } })
  expect(webBody).not.toHaveProperty('nextCursor')

  const first = await call('audit_logs_list', { action: 'secret.demo', pageSize: 1 })
  expect(first.result?.structuredContent).toMatchObject({ total: 2, pageSize: 1, nextCursor: expect.any(String) })
  expect(JSON.stringify(first.result?.structuredContent)).not.toContain('plain-secret')
  const second = await call('audit_logs_list', { action: 'secret.demo', pageSize: 1, cursor: String(first.result?.structuredContent?.nextCursor) })
  expect(second.result?.structuredContent).toMatchObject({ logs: [expect.objectContaining({ id: 'audit-older' })] })
  expect(second.result?.structuredContent).not.toHaveProperty('nextCursor')
  const invalid = await call('audit_logs_list', { cursor: '!' })
  expect(invalid.result?.content?.[0].text).toContain('INVALID_CURSOR')
  const filtered = await call('audit_logs_list', { action: 'secret.demo', source: 'mcp', connectionId: grant })
  expect(filtered.result?.structuredContent).toMatchObject({ total: 1, logs: [expect.objectContaining({ id: 'audit-older' })] })
})

it('updates user settings through both entries with one audit each', async () => {
  const cookie = await login()
  const web = await adminApi(cookie, '/system/user-settings', { expectedRevision: 0, changes: { 'user_settings.mine.show_notification_prefs_entry': false } }, 'PUT')
  expect(web.status).toBe(200)
  const saved = await web.json<{ revision: number; fields: Record<string, { value: unknown }> }>()
  expect(saved.revision).toBe(1)
  expect(saved.fields['user_settings.mine.show_notification_prefs_entry']).toEqual({ value: false, source: 'stored' })
  const mcp = await call('system_user_settings_update', { expectedRevision: 1, changes: { 'user_settings.mine.show_notification_prefs_entry': true } })
  expect(mcp.result?.structuredContent).toMatchObject({ revision: 2 })
  const again = await adminApi(cookie, '/system/user-settings')
  expect(await again.json()).toMatchObject({ revision: 2, fields: { 'user_settings.mine.show_notification_prefs_entry': { value: true, source: 'stored' } } })
  const audits = await db.prepare("SELECT json_extract(detail,'$.source') AS source FROM audit_logs WHERE action='put.system.user-settings' ORDER BY created_at").all()
  expect(audits.results).toEqual([{ source: 'web' }, { source: 'mcp' }])
})
