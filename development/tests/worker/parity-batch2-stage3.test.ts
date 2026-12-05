import { createExecutionContext } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it, vi } from 'vitest'
import migration from '../../../migrations/0050_mcp_admin.sql?raw'
import notificationSql from '../../../migrations/0045_notification_tables.sql?raw'
import refreshSql from '../../../migrations/0046_catalog_refresh_jobs.sql?raw'
import retrySql from '../../../migrations/0047_catalog_refresh_retry_operations.sql?raw'
import planSql from '../../../migrations/0031_plan_schema.sql?raw'
import { app } from '../../../worker/app.js'
import { stageMaterial } from '../../../worker/catalog/admin-service.js'
import { ACCOUNTS_D1_READY_KEY, markModuleReady } from '../../../worker/db/module-switch'
import { tokenDigest } from '../../../worker/mcp/oauth'
import { splitSqlStatements } from './d1'
import { enableD1Modules, jsonRequest, login, resetData, setupAdmin, TEST_ORIGIN, withCookie } from './helpers'
import {
  cancelCatalogSyncAction, createCatalogNodeAction, createCatalogRefreshJob, previewSourceDiffAction,
  refreshCatalogSourceAction, updateCatalogNodeAction,
} from '../../../worker/catalog/admin-actions'

const db = env.DB
const origin = 'http://127.0.0.1:49158'
const endpoint = new URL('/mcp', origin)
const grant = 'stage3-parity-batch2'
const access = 'f'.repeat(64)
const secret = 'stage3-parity-secret'
const permissions = [
  'catalog.nodes.create', 'catalog.nodes.update',
  'catalog.sources.create', 'catalog.sources.refresh', 'catalog.sources.preview', 'catalog.sources.cancel',
  'catalog.refresh.create',
]
const ssLine = (name: string) => `ss://${btoa(`aes-128-gcm:${secret}`)}@ss.example.com:8388#${encodeURIComponent(name)}`
const nodeBody = (displayName: string) => ({
  displayName, protocol: 'shadowsocks', server: 'ss.example.com', port: 8388,
  credentials: { method: 'aes-128-gcm', password: secret },
})

const run = (sql: string) => db.batch(splitSqlStatements(sql).map(statement => db.prepare(statement)))
const adminApi = (cookie: string, path: string, body?: unknown, method = 'POST') => exports.default.fetch(TEST_ORIGIN + '/api/admin' + path,
  withCookie(cookie, body === undefined && method === 'GET'
    ? { method, headers: { origin: TEST_ORIGIN } }
    : jsonRequest(body ?? {}, { method, headers: { origin: TEST_ORIGIN } })))
const call = async (name: string, args: Record<string, unknown> = {}, bindings: Env = env) => {
  const response = await app.fetch(new Request(endpoint, {
    method: 'POST',
    headers: { authorization: `Bearer ${access}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  }), bindings, createExecutionContext())
  const body = await response.json<{ result?: { structuredContent?: Record<string, unknown>; isError?: boolean; content?: { text: string }[] } }>()
  return body.result
}
async function tool(name: string, args: Record<string, unknown> = {}) {
  const result = await call(name, args)
  expect(result?.isError).not.toBe(true)
  return result
}
async function auditSources(action: string, targetId?: string) {
  const rows = targetId === undefined
    ? await db.prepare(`SELECT json_extract(detail,'$.source') AS source FROM audit_logs WHERE action=? ORDER BY source`).bind(action).all<{ source: string }>()
    : await db.prepare(`SELECT json_extract(detail,'$.source') AS source FROM audit_logs WHERE action=? AND target_id=? ORDER BY source`).bind(action, targetId).all<{ source: string }>()
  return rows.results.map(row => row.source)
}

async function ensureMcp() {
  if (!await db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='mcp_grants'").first()) await run(migration)
  if (!await db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='catalog_refresh_jobs'").first()) {
    await run(planSql)
    await run(notificationSql)
    await run(refreshSql)
    await run(retrySql)
  }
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
    db.prepare(`DELETE FROM audit_logs WHERE action IN ('catalog.node.create','catalog.node.update','catalog.source.refresh','catalog.source.preview_diff','catalog.source.cancel_sync','catalog.refresh_job.create')`),
  ])
  const expiry = Date.now() + 300_000
  await db.prepare(`INSERT INTO mcp_grants (id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
    VALUES (?, 'usr_1', 0, 'subpanel-sdk-local', ?, ?, '{"users":"all"}', ?, ?)`).bind(grant, endpoint.href, JSON.stringify(permissions), expiry, Date.now()).run()
  await db.prepare('INSERT INTO mcp_tokens(digest,grant_id,kind,expires_at) VALUES (?,?,?,?)')
    .bind(await tokenDigest(access), grant, 'access', expiry).run()
})

it('keeps batch2 write inputs strict', () => {
  for (const action of [createCatalogNodeAction, updateCatalogNodeAction, refreshCatalogSourceAction, previewSourceDiffAction, cancelCatalogSyncAction, createCatalogRefreshJob]) {
    expect(action.inputSchema.additionalProperties).toBe(false)
  }
})

it('preserves direct node create and rename across web and MCP', async () => {
  const cookie = await login()
  const web = await adminApi(cookie, '/catalog/nodes', nodeBody('网页直建节点'))
  expect(web.status).toBe(201)
  const webNode = (await web.json<{ node: { id: string; displayName: string } }>()).node
  expect(webNode.displayName).toBe('网页直建节点')
  expect(JSON.stringify(webNode)).not.toContain(secret)
  expect(await auditSources('catalog.node.create', webNode.id)).toEqual(['web'])
  const staged = await stageMaterial(env, nodeBody('委托直建节点'))
  const delegated = await tool('catalog_nodes_create', { key: crypto.randomUUID(), ...staged, displayName: '委托直建节点' })
  const mcpNode = delegated.structuredContent?.node as { id: string; displayName: string }
  expect(mcpNode.displayName).toBe('委托直建节点')
  expect(JSON.stringify(delegated)).not.toContain(secret)
  expect(await auditSources('catalog.node.create', mcpNode.id)).toEqual(['mcp'])

  const webRenamed = await adminApi(cookie, `/catalog/nodes/${webNode.id}`, { displayName: '网页改名节点' }, 'PATCH')
  expect(webRenamed.status).toBe(200)
  expect((await webRenamed.json<{ node: { displayName: string } }>()).node.displayName).toBe('网页改名节点')
  expect(await auditSources('catalog.node.update', webNode.id)).toEqual(['web'])
  const mcpRenamed = await tool('catalog_nodes_update', { nodeId: mcpNode.id, displayName: '委托改名节点' })
  expect((mcpRenamed.structuredContent?.node as { displayName: string }).displayName).toBe('委托改名节点')
  expect(await auditSources('catalog.node.update', mcpNode.id)).toEqual(['mcp'])
})

it('keeps manual source refresh and preview-diff errors identical on both entries', async () => {
  const cookie = await login()
  const created = await adminApi(cookie, '/catalog/sources', { type: 'manual', name: '手动来源', content: ssLine('手动节点') })
  expect(created.status).toBe(201)
  const sourceId = (await created.json<{ source: { id: string } }>()).source.id
  const webRefresh = await adminApi(cookie, `/catalog/sources/${sourceId}/refresh`, {})
  expect(webRefresh.status).toBeGreaterThanOrEqual(400)
  expect(await webRefresh.json()).toMatchObject({ error: { code: 'CATALOG_SOURCE_TYPE_INVALID' } })
  const mcpRefresh = await call('catalog_sources_refresh_create', { sourceId })
  expect(mcpRefresh?.content?.[0].text).toContain('CATALOG_SOURCE_TYPE_INVALID')
  expect(await auditSources('catalog.source.refresh', sourceId)).toEqual([])
  const webDiff = await adminApi(cookie, `/catalog/sources/${sourceId}/preview-diff`, {})
  expect(webDiff.status).toBeGreaterThanOrEqual(400)
  expect(await webDiff.json()).toMatchObject({ error: { code: 'CATALOG_SOURCE_TYPE_INVALID' } })
  const mcpDiff = await call('catalog_sources_preview_diff_create', { sourceId })
  expect(mcpDiff?.content?.[0].text).toContain('CATALOG_SOURCE_TYPE_INVALID')
  expect(await auditSources('catalog.source.preview_diff', sourceId)).toEqual([])
})

it('preserves cancel-sync across web and MCP with one audit per entry', async () => {
  const cookie = await login()
  const created = await adminApi(cookie, '/catalog/sources', { type: 'manual', name: '取消来源', content: ssLine('取消节点') })
  expect(created.status).toBe(201)
  const sourceId = (await created.json<{ source: { id: string } }>()).source.id
  const web = await adminApi(cookie, `/catalog/sources/${sourceId}/cancel-sync`, {})
  expect(web.status).toBe(200)
  expect(await web.json()).toEqual({ cancelled: false })
  expect(await auditSources('catalog.source.cancel_sync', sourceId)).toEqual(['web'])
  const delegated = await tool('catalog_sources_cancel_sync_create', { sourceId })
  expect(delegated.structuredContent).toEqual({ cancelled: false })
  expect(await auditSources('catalog.source.cancel_sync', sourceId)).toEqual(['mcp', 'web'])
})

it('creates refresh jobs through both entries with a queue and reports the same error without one', async () => {
  const cookie = await login()
  const requestId = crypto.randomUUID()
  const webNoQueue = await adminApi(cookie, '/catalog/refresh-jobs', { requestId })
  expect(webNoQueue.status).toBe(503)
  expect(await webNoQueue.json()).toMatchObject({ error: { code: 'REFRESH_QUEUE_UNAVAILABLE' } })
  const mcpNoQueue = await call('catalog_refresh_jobs_create', { requestId, key: crypto.randomUUID() })
  expect(mcpNoQueue?.content?.[0].text).toContain('REFRESH_QUEUE_UNAVAILABLE')
  expect(await auditSources('catalog.refresh_job.create')).toEqual([])

  const messages: { requestId: string }[] = []
  const queue = { messages, send: vi.fn(async (body: { requestId: string }) => { messages.push(body); return {} as never }) }
  const routeEnv = { ...env, CATALOG_REFRESH_QUEUE: queue }
  const queued = await app.fetch(new Request(`${TEST_ORIGIN}/api/admin/catalog/refresh-jobs`, {
    method: 'POST', headers: { cookie, origin: TEST_ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ requestId }),
  }), routeEnv, createExecutionContext())
  expect(queued.status).toBe(202)
  const job = (await queued.json<{ job: { id: string } }>()).job
  expect(job).toMatchObject({ trigger: 'manual', status: 'empty', total: 0 })
  expect(messages).toEqual([{ requestId }])
  expect(await auditSources('catalog.refresh_job.create', job.id)).toEqual(['web'])

  const delegatedId = crypto.randomUUID()
  const args = { requestId: delegatedId, key: crypto.randomUUID() }
  const delegated = await call('catalog_refresh_jobs_create', args, routeEnv)
  expect(delegated?.isError).not.toBe(true)
  expect(delegated?.structuredContent).toEqual({
    created: true, job: {
      ...job, id: expect.any(String), createdAt: expect.any(String), finishedAt: expect.any(String),
    },
  })
  expect((await call('catalog_refresh_jobs_create', args, routeEnv))?.structuredContent)
    .toEqual(delegated?.structuredContent)
  expect(messages).toEqual([{ requestId }, { requestId: delegatedId }])
  expect(await auditSources('catalog.refresh_job.create')).toEqual(['mcp', 'web'])
})
