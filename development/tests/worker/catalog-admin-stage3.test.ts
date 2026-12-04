import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import migration from '../../../migrations/0050_mcp_admin.sql?raw'
import tasks from '../../../migrations/0052_plan_mcp_tasks.sql?raw'
import { stageMaterial } from '../../../worker/catalog/admin-service'
import { ACCOUNTS_D1_READY_KEY, markModuleReady } from '../../../worker/db/module-switch'
import { tokenDigest } from '../../../worker/mcp/oauth'
import { splitSqlStatements } from './d1'
import { enableD1Modules, jsonRequest, login, resetData, setupAdmin, TEST_ORIGIN, withCookie } from './helpers'

const db = env.DB
const origin = 'http://127.0.0.1:49158'
const endpoint = new URL('/mcp', origin)
const grant = 'stage3-catalog'
const access = 'd'.repeat(64)
const secret = 'stage3-node-secret'
const permissions = [
  'catalog.list', 'catalog.preview', 'catalog.sources.create', 'catalog.sources.update', 'catalog.sources.delete',
  'catalog.nodes.create', 'catalog.nodes.details', 'catalog.nodes.test', 'catalog.groups.create',
  'catalog.refresh.create', 'compile_jobs.list', 'compile_jobs.batch',
]
const ssLine = (name: string) => `ss://${btoa(`aes-128-gcm:${secret}`)}@ss.example.com:8388#${encodeURIComponent(name)}`

const run = (sql: string) => db.batch(splitSqlStatements(sql).map(statement => db.prepare(statement)))
const adminApi = (cookie: string, path: string, body?: unknown, method = 'POST') => exports.default.fetch(TEST_ORIGIN + '/api/admin' + path,
  withCookie(cookie, body === undefined && method === 'GET'
    ? { method, headers: { origin: TEST_ORIGIN } }
    : jsonRequest(body ?? {}, { method, headers: { origin: TEST_ORIGIN } })))
const call = (name: string, args: Record<string, unknown> = {}) => exports.default.fetch(endpoint, {
  method: 'POST',
  headers: { authorization: `Bearer ${access}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
})

async function tool(name: string, args: Record<string, unknown> = {}) {
  const response = await call(name, args)
  expect(response.status).toBe(200)
  const body = await response.json<{ result: { structuredContent?: Record<string, unknown>; isError?: boolean; content?: { text: string }[] } }>()
  return body.result
}

async function ensureMcp() {
  if (!await db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='mcp_grants'").first()) await run(migration)
  if (!await db.prepare("SELECT 1 FROM pragma_table_info('mcp_approvals') WHERE name='snapshot_json'").first()) await run(tasks)
}

beforeEach(async () => {
  await resetData()
  await enableD1Modules()
  await markModuleReady(env.DB, ACCOUNTS_D1_READY_KEY)
  await setupAdmin()
  await ensureMcp()
  await db.prepare(`INSERT INTO system_settings(key,value,updated_at) VALUES ('mcp_enabled','true',?)
    ON CONFLICT(key) DO UPDATE SET value='true', updated_at=excluded.updated_at`).bind(new Date().toISOString()).run()
  await db.batch([
    db.prepare('DELETE FROM mcp_idempotency WHERE grant_id=?').bind(grant),
    db.prepare('DELETE FROM mcp_approvals WHERE grant_id=?').bind(grant),
    db.prepare('DELETE FROM mcp_tokens WHERE grant_id=?').bind(grant),
    db.prepare('DELETE FROM mcp_grants WHERE id=?').bind(grant),
  ])
  const expiry = Date.now() + 300_000
  await db.prepare(`INSERT INTO mcp_grants (id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
    VALUES (?, 'usr_1', 0, 'subpanel-sdk-local', ?, ?, '{"users":"all"}', ?, ?)`).bind(grant, endpoint.href, JSON.stringify(permissions), expiry, Date.now()).run()
  await db.prepare('INSERT INTO mcp_tokens(digest,grant_id,kind,expires_at) VALUES (?,?,?,?)')
    .bind(await tokenDigest(access), grant, 'access', expiry).run()
})

it('preserves source create responses and replays the same MCP retry key', async () => {
  const cookie = await login()
  const web = await adminApi(cookie, '/catalog/sources', { type: 'manual', name: '网页来源', content: ssLine('网页节点') })
  expect(web.status).toBe(201)
  const webText = await web.text()
  expect(webText).not.toContain(secret)
  const webSource = JSON.parse(webText).source as { id: string; name: string }
  expect(webSource.name).toBe('网页来源')
  expect(await db.prepare(`SELECT json_extract(detail,'$.source') AS source FROM audit_logs
    WHERE action='catalog.source.create' AND target_id=?`).bind(webSource.id).all()).toMatchObject({ results: [{ source: 'web' }] })
  expect(await db.prepare("SELECT count(*) AS count FROM mcp_idempotency WHERE grant_id=? AND action_id='catalog_sources_create'").bind(grant).first('count')).toBe(0)

  const staged = await stageMaterial(env, { type: 'manual', name: '委托来源', content: ssLine('委托节点') })
  const input = { key: crypto.randomUUID(), ...staged, type: 'manual', name: '委托来源' }
  const first = await tool('catalog_sources_create', input)
  expect(JSON.stringify(first)).not.toContain(secret)
  expect(await tool('catalog_sources_create', input)).toEqual(first)
  const conflict = await tool('catalog_sources_create', { ...input, name: '另一来源' })
  expect(conflict.content?.[0].text).toContain('IDEMPOTENCY_CONFLICT')
  expect(await env.DATA.get(`catalog-material:${staged.materialRef}`)).toBeNull()
  const sourceId = (first.structuredContent?.source as { id: string }).id
  expect(await db.prepare(`SELECT json_extract(detail,'$.source') AS source FROM audit_logs
    WHERE action='catalog.source.create' AND target_id=?`).bind(sourceId).all()).toMatchObject({ results: [{ source: 'mcp' }] })
  const listed = await tool('catalog_list')
  expect(JSON.stringify(listed)).not.toContain(secret)
})

it('returns node plaintext on the web and a redacted projection to MCP', async () => {
  const cookie = await login()
  expect((await adminApi(cookie, '/catalog/sources', { type: 'manual', name: '明细来源', content: ssLine('明细节点') })).status).toBe(201)
  const catalog = await adminApi(cookie, '/catalog', undefined, 'GET')
  const nodeId = (await catalog.json<{ nodes: { id: string }[] }>()).nodes[0].id
  const details = await adminApi(cookie, `/catalog/nodes/${nodeId}/details`)
  expect(details.status).toBe(200)
  expect(details.headers.get('cache-control')).toBe('no-store')
  expect(await details.text()).toContain(secret)
  const webOutput = await adminApi(cookie, `/catalog/nodes/${nodeId}/test-output`, { client: 'mihomo' })
  expect(webOutput.headers.get('cache-control')).toBe('no-store')
  expect(await webOutput.json()).toHaveProperty('body')

  const mcpDetails = await tool('catalog_nodes_details_create', { nodeId })
  expect(JSON.stringify(mcpDetails)).not.toContain(secret)
  expect(mcpDetails.structuredContent).toMatchObject({ nodeId, rawVariantCount: expect.any(Number) })
  expect(mcpDetails.structuredContent).not.toHaveProperty('credentials')
  const mcpOutput = await tool('catalog_nodes_test_output_create', { nodeId, client: 'mihomo' })
  expect(mcpOutput.structuredContent).not.toHaveProperty('body')
  expect(JSON.stringify(mcpOutput)).not.toContain(secret)
  const audits = await db.prepare(`SELECT detail FROM audit_logs
    WHERE action IN ('catalog_nodes_details_create','catalog_nodes_test_output_create')`).all<{ detail: string }>()
  expect(audits.results.length).toBeGreaterThan(0)
  expect(audits.results.some(row => row.detail.includes(secret))).toBe(false)
})

it('requires a panel approval for source delete and rejects a self-reported confirmation', async () => {
  const cookie = await login()
  const created = await adminApi(cookie, '/catalog/sources', { type: 'manual', name: '待删除', content: ssLine('删除节点') })
  const sourceId = (await created.json<{ source: { id: string } }>()).source.id
  const removed = await exports.default.fetch(TEST_ORIGIN + '/api/admin/catalog/sources/' + sourceId, withCookie(cookie, { method: 'DELETE', headers: { origin: TEST_ORIGIN } }))
  expect(removed.status).toBe(204)
  expect(await removed.text()).toBe('')
  expect(await db.prepare(`SELECT json_extract(detail,'$.source') AS source FROM audit_logs
    WHERE action='catalog.source.delete' AND target_id=?`).bind(sourceId).all()).toMatchObject({ results: [{ source: 'web' }] })

  const keptResponse = await adminApi(cookie, '/catalog/sources', { type: 'manual', name: '待审批', content: ssLine('审批节点') })
  const kept = (await keptResponse.json<{ source: { id: string } }>()).source.id
  const rejected = await tool('catalog_sources_delete', { sourceId: kept, confirmed: true })
  expect(rejected.content?.[0].text).toContain('VALIDATION_FAILED')
  const preview = await tool('catalog_sources_delete', { sourceId: kept })
  const approvalId = String(preview.structuredContent?.approvalId)
  expect(preview.structuredContent).toMatchObject({ state: 'approval_required', sourceId: kept, approvalUrl: expect.stringContaining('approval=' + approvalId) })
  expect((await adminApi(cookie, '/catalog/sources/' + kept, { name: '版本变化' }, 'PUT')).status).toBe(200)
  const stale = await adminApi(cookie, '/system/agent/approvals/' + approvalId)
  expect(stale.status).toBe(409)
  expect(await stale.json()).toMatchObject({ error: { code: 'VERSION_CONFLICT' } })

  const current = await tool('catalog_sources_delete', { sourceId: kept })
  const freshId = String(current.structuredContent?.approvalId)
  const view = await adminApi(cookie, '/system/agent/approvals/' + freshId, undefined, 'GET')
  expect(view.status).toBe(200)
  expect(await view.json()).toMatchObject({ actionId: 'catalog_sources_delete', sourceId: kept, sourceName: '版本变化' })
  expect((await adminApi(cookie, '/system/agent/approvals/' + freshId)).status).toBe(200)
  expect((await adminApi(cookie, '/system/agent/approvals/' + freshId)).status).toBe(409)
  const deleted = await tool('catalog_sources_delete', { sourceId: kept, approvalId: freshId })
  expect(deleted.structuredContent).toMatchObject({ state: 'deleted', sourceId: kept })
  const again = await tool('catalog_sources_delete', { sourceId: kept, approvalId: freshId })
  expect(again.content?.[0].text).toContain('OBJECT_NOT_FOUND')
  expect(await db.prepare(`SELECT json_extract(detail,'$.source') AS source FROM audit_logs
    WHERE action='catalog.source.delete' AND target_id=?`).bind(kept).all()).toMatchObject({ results: [{ source: 'mcp' }] })
})
