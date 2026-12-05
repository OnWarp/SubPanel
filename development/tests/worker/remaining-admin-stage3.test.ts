import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import migration from '../../../migrations/0050_mcp_admin.sql?raw'
import { activityContext, writeActivity } from '../../../worker/activity/events'
import { sharesCreate, sharesDisable, sharesRevoke, shareSettingsUpdate } from '../../../worker/shares/admin-actions'
import { ticketsClose, ticketsReopen, ticketsReplies } from '../../../worker/tickets/admin-actions'
import { jobsExpiryRemindersCreate } from '../../../worker/admin/admin-actions'
import { tokenDigest } from '../../../worker/mcp/oauth'
import { putSetting } from '../../../worker/db/settings-repository'
import { installActivitySchema, splitSqlStatements } from './d1'
import { bindFixtureTemplate, createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

const db = env.DB
const origin = 'http://127.0.0.1:49158'
const resource = `${origin}/mcp`
const grant = 'stage3-remaining'
const access = 'f'.repeat(64)
const permissions = [
  'activity.events.read', 'overview.read', 'stats.read', 'jobs.expiry_reminders', 'tickets.read', 'tickets.reply',
  'tickets.close', 'tickets.reopen', 'shares.read', 'shares.create', 'shares.disable', 'shares.revoke',
  'shares.settings.read', 'shares.settings.write',
]

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const response = await exports.default.fetch(resource, {
    method: 'POST',
    headers: { authorization: `Bearer ${access}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const body = await response.json<{ result?: { structuredContent?: Record<string, unknown>; isError?: boolean; content?: { text: string }[] } }>()
  return { status: response.status, result: body.result }
}

const webWrite = (cookie: string, path: string, args: Record<string, unknown>, method = 'POST') =>
  exports.default.fetch(`${TEST_ORIGIN}${path}`, jsonRequest(args, withCookie(cookie, { method })))

async function expectWriteAudits(action: string) {
  const rows = await db.prepare(`SELECT json_extract(detail,'$.source') AS source
    FROM audit_logs WHERE action=? ORDER BY source`).bind(action).all<{ source: string }>()
  expect(rows.results).toEqual([{ source: 'mcp' }, { source: 'web' }])
}

beforeEach(async () => {
  await setupContractedPlansAdmin()
  await installActivitySchema()
  const ready = await db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='mcp_grants'").first()
  if (!ready) await db.batch(splitSqlStatements(migration).map(sql => db.prepare(sql)))
  await db.batch([
    db.prepare('DELETE FROM mcp_tokens'),
    db.prepare('DELETE FROM mcp_grants'),
    db.prepare("DELETE FROM audit_logs WHERE action='jobs_expiry_reminders_create'"),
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

it('keeps share and ticket writes strict and free of plaintext secrets', () => {
  for (const action of [sharesCreate, sharesDisable, sharesRevoke, shareSettingsUpdate, ticketsReplies, ticketsClose, ticketsReopen, jobsExpiryRemindersCreate]) {
    expect(action.inputSchema.additionalProperties).toBe(false)
  }
  expect(sharesCreate.inputSchema.properties).not.toHaveProperty('password')
  expect(JSON.stringify(ticketsReplies.inputSchema.properties)).not.toContain('password')
})

it('masks activity addresses for MCP and keeps the web detail address', async () => {
  await putSetting(db, 'activity_log_collect_ip', true)
  const context = { ...activityContext(), ip: '203.0.113.42' }
  await writeActivity(db, context, {
    type: 'subscription.fetch', subjectUserId: 'usr_1', actorType: 'anonymous', outcome: 'returned', httpStatus: 200,
    clientName: 'unknown', details: { subscriptionType: 'aggregate', sourceTrust: 'unknown' },
  })
  const cookie = await login()
  const web = await exports.default.fetch(`${TEST_ORIGIN}/api/admin/activity-events/${context.id}`, withCookie(cookie))
  expect(web.status).toBe(200)
  expect(await web.json()).toMatchObject({ event: { id: context.id, ip: '203.0.113.42' } })
  const delegated = await call('activity_events_detail', { id: context.id })
  expect(delegated.result?.isError).not.toBe(true)
  expect(delegated.result?.structuredContent).toMatchObject({ event: { id: context.id, ip: '203.0.113.*' } })
  expect(JSON.stringify(delegated.result?.structuredContent)).not.toContain('203.0.113.42')
})

it('keeps overview, stats, tickets and the reminder job on the shared executor', async () => {
  const cookie = await login()
  const overview = await exports.default.fetch(`${TEST_ORIGIN}/api/admin/overview`, withCookie(cookie))
  expect(overview.status).toBe(200)
  const overviewBody = await overview.json<{ generatedAt: string }>()
  expect(overviewBody.generatedAt).toEqual(expect.any(String))
  const stats = await exports.default.fetch(`${TEST_ORIGIN}/api/admin/stats`, withCookie(cookie))
  expect(stats.status).toBe(200)
  expect(await stats.json()).toMatchObject({ users: expect.any(Number), pendingTickets: expect.any(Number) })
  const tickets = await exports.default.fetch(`${TEST_ORIGIN}/api/admin/tickets`, withCookie(cookie))
  expect(tickets.status).toBe(200)
  expect(await tickets.json()).toMatchObject({ tickets: expect.any(Array), total: expect.any(Number), page: 1, pageSize: 20 })

  const job = await call('jobs_expiry_reminders_create')
  expect(job.result?.isError).not.toBe(true)
  expect(job.result?.structuredContent).toMatchObject({ processed: expect.any(Number), sent: expect.any(Number), failed: expect.any(Number), skipped: expect.any(Number) })
  const webJob = await webWrite(cookie, '/api/admin/jobs/expiry-reminders', {})
  expect(webJob.status).toBe(200)
  expect(await webJob.json()).toEqual(job.result?.structuredContent)
  await expectWriteAudits('jobs_expiry_reminders_create')

  const missingKey = await call('shares_create', { userId: 'usr_1', scope: { type: 'unified' } })
  expect(missingKey.result?.content?.[0].text).toContain('VALIDATION_FAILED')
  const plaintext = await call('shares_create', { userId: 'usr_1', scope: { type: 'unified' }, password: 'share-secret', key: 'share-1' })
  expect(plaintext.result?.content?.[0].text).toContain('VALIDATION_FAILED')
})

it('preserves ticket reply, close and reopen across web and MCP', async () => {
  const password = 'ticket-fixture-password'
  expect((await createFixtureAccount('ticket-parity', password)).status).toBe(201)
  const member = await login('ticket-parity', password)
  const admin = await login()
  const ids = await Promise.all(['Web ticket', 'MCP ticket'].map(async title => {
    const response = await webWrite(member, '/api/tickets', { title, body: 'Initial report', level: 0 })
    expect(response.status).toBe(201)
    return (await response.json<{ ticket: { id: number } }>()).ticket.id
  }))
  const [webId, mcpId] = ids
  for (const [endpoint, action, body, expected] of [
    ['replies', 'tickets_replies', { body: 'Fixture reply' }, { reopened: false, reply: { body: 'Fixture reply' } }],
    ['close', 'tickets_close', {}, { ticket: { status: 'closed' } }],
    ['reopen', 'tickets_reopen', {}, { ticket: { status: 'open' } }],
  ] as const) {
    const response = await webWrite(admin, `/api/admin/tickets/${webId}/${endpoint}`, body)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ...expected, ticket: { ...('ticket' in expected && expected.ticket), id: webId } })
    const delegated = await call(action, { id: mcpId, ...body })
    expect(delegated.result?.structuredContent).toMatchObject({ ...expected, ticket: { ...('ticket' in expected && expected.ticket), id: mcpId } })
    await expectWriteAudits(action)
  }
})

it('preserves the share settings document across web and MCP', async () => {
  const admin = await login()
  const response = await exports.default.fetch(`${TEST_ORIGIN}/api/admin/share-settings`, withCookie(admin))
  expect(response.status).toBe(200)
  const { settings } = await response.json<{ settings: Record<string, unknown> }>()
  const update = { ...settings, maxValidityDays: 17 }
  const web = await webWrite(admin, '/api/admin/share-settings', update, 'PUT')
  expect(web.status).toBe(200)
  expect(await web.json()).toEqual({ settings: update })
  expect((await call('share_settings_update', update)).result?.structuredContent).toEqual({ settings: update })
  await expectWriteAudits('share_settings_update')
})

it('preserves administrator share writes and records only one mutation audit per entry', async () => {
  const admin = await login()
  const account = await createFixtureAccount('share-parity', 'share-fixture-password')
  expect(account.status).toBe(201)
  const { user: { id: userId } } = await account.json<{ user: { id: string } }>()
  const source = await webWrite(admin, '/api/admin/catalog/sources', {
    name: '分享测试来源', type: 'manual', content: `ss://${btoa('aes-128-gcm:fixture')}@share.example.test:8388#fixture`,
  })
  expect(source.status).toBe(201)
  const { source: { id: sourceId } } = await source.json<{ source: { id: string } }>()
  const group = await webWrite(admin, '/api/admin/catalog/groups', {
    name: '分享测试组', sourceIds: [sourceId], includedNodeIds: [], excludedNodeIds: [], nodeOrder: [],
  })
  expect(group.status).toBe(201)
  const { group: { id: groupId } } = await group.json<{ group: { id: string } }>()
  const { id: templateId } = await bindFixtureTemplate(userId, { name: '分享测试模板', groupIds: [groupId] })
  const input = { userId, scope: { type: 'template', templateId } }
  const created = await webWrite(admin, '/api/admin/shares', input)
  expect(created.status).toBe(201)
  const web = await created.json<{ share: { id: string }; token: string }>()
  expect(web.token).toEqual(expect.any(String))
  const request = { ...input, key: 'share-parity-create' }
  const mcp = await call('shares_create', request)
  expect(mcp.result?.structuredContent).toMatchObject({ share: { id: expect.any(String), ownerUserId: userId, status: 'active' } })
  expect(mcp.result?.structuredContent).not.toHaveProperty('token')
  expect(await call('shares_create', request)).toEqual(mcp)
  const { share: { id: mcpId } } = mcp.result!.structuredContent as { share: { id: string } }
  for (const [mode, status] of [['disable', 'disabled'], ['revoke', 'revoked']] as const) {
    const changed = await webWrite(admin, `/api/admin/shares/${web.share.id}/${mode}`, {})
    expect(changed.status).toBe(200)
    expect(await changed.json()).toMatchObject({ share: { id: web.share.id, status } })
    expect((await call('shares_' + mode, { id: mcpId })).result?.structuredContent).toMatchObject({ share: { id: mcpId, status } })
  }
  for (const [id, source] of [[web.share.id, 'web'], [mcpId, 'mcp']]) {
    const { results } = await db.prepare(`SELECT action, json_extract(detail,'$.source') AS source
      FROM audit_logs WHERE target_id=? ORDER BY action`).bind(id).all()
    expect(results).toEqual(['create', 'disabled', 'revoked'].map(action => ({ action: 'subscription.share.' + action, source })))
  }
})
