import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import migration from '../../../migrations/0050_mcp_admin.sql?raw'
import { ACCOUNTS_D1_READY_KEY, markModuleReady } from '../../../worker/db/module-switch'
import { tokenDigest } from '../../../worker/mcp/oauth'
import { splitSqlStatements } from './d1'
import { enableD1Modules, jsonRequest, login, resetData, setupAdmin, TEST_ORIGIN, withCookie } from './helpers'
import { activitySettingsUpdate } from '../../../worker/activity/admin-actions'
import { remindersUpdate } from '../../../worker/admin/admin-actions'
import {
  createCatalogGroupAction, deleteCatalogGroupAction, updateCatalogGroupAction, updateCatalogSourceAction,
} from '../../../worker/catalog/admin-actions'

const db = env.DB
const origin = 'http://127.0.0.1:49158'
const endpoint = new URL('/mcp', origin)
const grant = 'stage3-parity-batch1'
const access = 'e'.repeat(64)
const secret = 'stage3-parity-secret'
const permissions = [
  'activity.settings.write',
  'mail.reminders.write',
  'catalog.groups.create', 'catalog.groups.update', 'catalog.groups.delete',
  'catalog.sources.create', 'catalog.sources.update',
  'compile_jobs.run', 'compile_jobs.cancel',
]
const ssLine = (name: string) => `ss://${btoa(`aes-128-gcm:${secret}`)}@ss.example.com:8388#${encodeURIComponent(name)}`

const run = (sql: string) => db.batch(splitSqlStatements(sql).map(statement => db.prepare(statement)))
const adminApi = (cookie: string, path: string, body?: unknown, method = 'POST') => exports.default.fetch(TEST_ORIGIN + '/api/admin' + path,
  withCookie(cookie, body === undefined && method === 'GET'
    ? { method, headers: { origin: TEST_ORIGIN } }
    : jsonRequest(body ?? {}, { method, headers: { origin: TEST_ORIGIN } })))
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const response = await exports.default.fetch(endpoint, {
    method: 'POST',
    headers: { authorization: `Bearer ${access}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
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
    db.prepare(`DELETE FROM audit_logs WHERE action IN ('activity_settings_update','system_reminders_update','catalog.group.create','catalog.group.update','catalog.group.delete','catalog.source.create','catalog.source.update')`),
  ])
  const expiry = Date.now() + 300_000
  await db.prepare(`INSERT INTO mcp_grants (id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
    VALUES (?, 'usr_1', 0, 'subpanel-sdk-local', ?, ?, '{"users":"all"}', ?, ?)`).bind(grant, endpoint.href, JSON.stringify(permissions), expiry, Date.now()).run()
  await db.prepare('INSERT INTO mcp_tokens(digest,grant_id,kind,expires_at) VALUES (?,?,?,?)')
    .bind(await tokenDigest(access), grant, 'access', expiry).run()
})

it('keeps batch1 write inputs strict', () => {
  for (const action of [activitySettingsUpdate, remindersUpdate, createCatalogGroupAction, updateCatalogGroupAction, deleteCatalogGroupAction, updateCatalogSourceAction]) {
    expect(action.inputSchema.additionalProperties).toBe(false)
  }
})

it('preserves activity settings across web and MCP with one audit per entry', async () => {
  const cookie = await login()
  const web = await adminApi(cookie, '/activity-settings', { activity_log_enabled: true, activity_log_collect_ip: false }, 'PUT')
  expect(web.status).toBe(200)
  expect(await web.json()).toEqual({ activity_log_enabled: true, activity_log_collect_ip: false })
  const delegated = await tool('activity_settings_update', { activity_log_enabled: false, activity_log_collect_ip: true })
  expect(delegated.structuredContent).toEqual({ activity_log_enabled: false, activity_log_collect_ip: true })
  expect(await auditSources('activity_settings_update')).toEqual(['mcp', 'web'])
})

it('preserves reminder days across web and MCP with one audit per entry', async () => {
  const cookie = await login()
  const web = await adminApi(cookie, '/system/reminders', { reminder_days: 7 }, 'PUT')
  expect(web.status).toBe(200)
  expect(await web.json()).toEqual({ reminder_days: 7 })
  const delegated = await tool('system_reminders_update', { reminder_days: 14 })
  expect(delegated.structuredContent).toEqual({ reminder_days: 14 })
  expect(await auditSources('system_reminders_update')).toEqual(['mcp', 'web'])
})

it.each([
  { command: 'run', status: 'completed', total: 0, compiled: 0 },
  { command: 'cancel', status: 'cancelled', total: 2, compiled: 1 },
])('audits a compile job $command once per entry', async ({ command, status, total, compiled }) => {
  const cookie = await login()
  const action = `compile_job.${command}`
  for (const source of ['web', 'mcp']) {
    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    await db.prepare(`INSERT INTO compile_jobs (id,actor_user_id,platform,operation_json,total,created_at,updated_at)
      VALUES (?, 'usr_1', 'auto', ?, ?, ?, ?)`).bind(id,
      JSON.stringify({ input: { action: 'assign', templateId: 'plan-fixture' } }), total, now, now).run()
    if (command === 'cancel') {
      await db.prepare(`INSERT INTO compile_job_items (job_id,subscription_id,outcome)
        VALUES (?, 'sub_1', 'applied'), (?, 'sub_2', NULL)`).bind(id, id).run()
    }
    const invoke = async () => {
      if (source === 'mcp') return (await tool(`compile_jobs_${command}`, { jobId: id }))?.structuredContent
      const response = await adminApi(cookie, `/compile-jobs/${id}/${command}`)
      expect(response.status).toBe(200)
      return response.json()
    }
    expect(await invoke()).toEqual({ job: {
      id, platform: 'auto', action: 'assign', planId: null, groupId: null, status, total,
      compiled, cacheHits: 0, skipped: 0, failures: 0, processed: compiled,
      lastFailureId: null, errorCode: null, createdAt: now, updatedAt: expect.any(String),
      durationMs: expect.any(Number), busy: 0,
    } })
    if (command === 'cancel') {
      expect(await invoke()).toMatchObject({ job: { id, status, compiled } })
      const outcomes = await db.prepare('SELECT outcome FROM compile_job_items WHERE job_id=? ORDER BY subscription_id').bind(id).all()
      expect(outcomes.results).toEqual([{ outcome: 'applied' }, { outcome: null }])
    } else if (source === 'web') {
      const replay = await adminApi(cookie, `/compile-jobs/${id}/run`)
      expect(replay.status).toBe(409)
      expect(await replay.json()).toMatchObject({ error: { code: 'COMPILE_JOB_UNAVAILABLE' } })
    } else {
      const replay = await call('compile_jobs_run', { jobId: id })
      expect(replay).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('COMPILE_JOB_UNAVAILABLE') }] })
    }
    const logs = await db.prepare(`SELECT action,json_extract(detail,'$.source') AS source
      FROM audit_logs WHERE target_id=?`).bind(id).all()
    expect(logs.results).toEqual([{ action, source }])
  }
})

it('preserves catalog group create, update and delete across web and MCP', async () => {
  const cookie = await login()
  const empty = { sourceIds: [], includedNodeIds: [], excludedNodeIds: [], nodeOrder: [] }
  const webCreated = await adminApi(cookie, '/catalog/groups', { name: 'Web 组', ...empty })
  expect(webCreated.status).toBe(201)
  const webGroup = (await webCreated.json<{ group: { id: string; name: string } }>()).group
  expect(webGroup.name).toBe('Web 组')
  expect(await auditSources('catalog.group.create', webGroup.id)).toEqual(['web'])
  const mcpCreated = await tool('catalog_groups_create', { key: crypto.randomUUID(), name: 'MCP 组', ...empty })
  const mcpGroup = mcpCreated.structuredContent?.group as { id: string; name: string }
  expect(mcpGroup.name).toBe('MCP 组')
  expect(await auditSources('catalog.group.create', mcpGroup.id)).toEqual(['mcp'])

  const webUpdated = await adminApi(cookie, `/catalog/groups/${webGroup.id}`, { name: 'Web 组改名', ...empty }, 'PUT')
  expect(webUpdated.status).toBe(200)
  expect((await webUpdated.json<{ group: { name: string } }>()).group.name).toBe('Web 组改名')
  expect(await auditSources('catalog.group.update', webGroup.id)).toEqual(['web'])
  const mcpUpdated = await tool('catalog_groups_update', { groupId: mcpGroup.id, name: 'MCP 组改名', ...empty })
  expect((mcpUpdated.structuredContent?.group as { name: string }).name).toBe('MCP 组改名')
  expect(await auditSources('catalog.group.update', mcpGroup.id)).toEqual(['mcp'])

  const webDeleted = await exports.default.fetch(TEST_ORIGIN + '/api/admin/catalog/groups/' + webGroup.id, withCookie(cookie, { method: 'DELETE', headers: { origin: TEST_ORIGIN } }))
  expect(webDeleted.status).toBe(204)
  expect(await auditSources('catalog.group.delete', webGroup.id)).toEqual(['web'])
  const mcpDeleted = await tool('catalog_groups_delete', { groupId: mcpGroup.id })
  expect(mcpDeleted.structuredContent).toMatchObject({ groupId: mcpGroup.id })
  expect(await auditSources('catalog.group.delete', mcpGroup.id)).toEqual(['mcp'])
})

it('preserves catalog source rename across web and MCP with one audit per entry', async () => {
  const cookie = await login()
  const created = await adminApi(cookie, '/catalog/sources', { type: 'manual', name: '改名前', content: ssLine('改名前节点') })
  expect(created.status).toBe(201)
  const sourceId = (await created.json<{ source: { id: string } }>()).source.id
  const web = await adminApi(cookie, `/catalog/sources/${sourceId}`, { name: '网页改名' }, 'PUT')
  expect(web.status).toBe(200)
  expect((await web.json<{ source: { name: string } }>()).source.name).toBe('网页改名')
  expect(await auditSources('catalog.source.update', sourceId)).toEqual(['web'])
  const delegated = await tool('catalog_sources_update', { sourceId, name: '委托改名' })
  expect(delegated.structuredContent).toMatchObject({ source: { name: '委托改名' } })
  expect(await auditSources('catalog.source.update', sourceId)).toEqual(['mcp', 'web'])
})
