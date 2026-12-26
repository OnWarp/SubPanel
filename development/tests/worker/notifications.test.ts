import { applyD1Migrations, createExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, expect, it, vi } from 'vitest'
import { notificationEvents, notificationRuleSchema, renderNotification, validNotificationRule } from '../../../shared/notification-events'
import { app } from '../../../worker/app'
import { getOrCreateCryptoMaterial, randomToken } from '../../../worker/platform/crypto'
import { tokenDigest } from '../../../worker/mcp/oauth'
import { enqueueNotification } from '../../../worker/notifications/delivery'
import { telegramChannel } from '../../../worker/notifications/telegram'
import { orderedMigrationQueries } from './d1'
import { ADMIN_PASSWORD, ADMIN_USERNAME, codeForEmail, installCodeCapture, jsonRequest, TEST_ORIGIN, uninstallCodeCapture, withCookie } from './helpers'

const db = env.DB
const root = '/api/admin/system/notifications'
const reference = 'TELEGRAM_BOT_TEST'
const migrations = import.meta.glob('../../../migrations/*.sql', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>
const rule = { enabled: true, mode: 'immediate', outcome: 'success', interval_minutes: 0, time_zone: 'UTC', template: null } as const

afterEach(() => { vi.unstubAllGlobals(); uninstallCodeCapture() })

it('validates Bot identity and chat and sends plain text using a fake transport', async () => {
  const calls: Array<{ method: string; body: unknown }> = []
  const transport: typeof fetch = async (url, init) => {
    const method = String(url).split('/').pop() ?? ''
    calls.push({ method, body: JSON.parse(String(init?.body)) })
    const responses: Record<string, object> = { getMe: { id: 4, is_bot: true }, getChat: { id: -42 }, sendMessage: { message_id: 5 } }
    return Response.json({ ok: true, result: responses[method] })
  }
  const adapter = telegramChannel(transport)
  expect(await adapter.validateConnection('opaque fixture')).toBe('4')
  expect(await adapter.validateTarget('opaque fixture', '-42')).toBe(true)
  expect(await adapter.validateTarget('opaque fixture', '-43')).toBe(false)
  expect(await adapter.send('opaque fixture', '-42', 'Test message')).toBe(true)
  expect(calls.at(-1)).toEqual({
    method: 'sendMessage', body: { chat_id: '-42', text: 'Test message', link_preview_options: { is_disabled: true } },
  })
  expect(await telegramChannel(async () => { throw new Error('transport failure') }).send('opaque fixture', '-42', 'Test')).toBe(false)
})

it('defines rule controls and limits rendering to registered fields', () => {
  expect(Object.keys(notificationEvents)).toEqual([
    'admin.login', 'user.login', 'user.registered', 'plan.created', 'user_plan.assigned',
    'user_plan.redeemed', 'user_plan.revoked', 'subscription.fetch', 'user_plan.expiring',
  ])
  expect(notificationEvents['subscription.fetch'].outcomes).toContain('denied')
  const custom = notificationRuleSchema.parse({ ...rule, template: '{{registrationMethod}} {{email}}' })
  expect(validNotificationRule('user.registered', custom)).toBe(false)
  expect(renderNotification('user.registered', custom.template, { registrationMethod: 'invite', email: 'private' }, 'UTC')).toBe('invite ')
})

it('migrates an empty D1 and delivers only enabled, verified, deduplicated activity events', async () => {
  expect((await db.prepare("SELECT name FROM sqlite_schema WHERE name='users'").first())).toBeNull()
  await applyD1Migrations(db, Object.entries(migrations).sort().map(([path, sql]) => ({
    name: path.split('/').at(-1)!, queries: orderedMigrationQueries(sql),
  })))
  const tables = await db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'notification_%' ORDER BY name").all()
  expect(tables.results).toEqual(['bindings', 'channels', 'connections', 'deliveries', 'delivery_attempts', 'events', 'outbox', 'policies', 'preferences', 'producer_modes', 'read_states', 'rules', 'shadow_decisions', 'targets', 'telegram_bind_tokens', 'telegram_bindings', 'telegram_webhook_updates', 'templates', 'user_locales']
    .map(name => ({ name: 'notification_' + name })).concat([{ name: 'notifications' }]))
  const fixtureBinding = () => [4, crypto.randomUUID()].join(':')
  const setupSecret = randomToken()
  await getOrCreateCryptoMaterial(env.DATA)
  let bindings = { ...env, BOOTSTRAP_SECRET: setupSecret, [reference]: fixtureBinding() }
  const outbound: Array<{ chat_id: string; text: string }> = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    switch (new URL(url).pathname.split('/').pop()) {
      case 'getMe': return Response.json({ ok: true, result: { id: 4, is_bot: true } })
      case 'getChat': return Response.json({ ok: true, result: { id: Number(body.chat_id) } })
      case 'sendMessage': outbound.push(body); return Response.json({ ok: true, result: { message_id: 5 } })
      default: throw new Error('Unexpected outbound request')
    }
  })

  async function call(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST', cookie = '') {
    const tasks: Promise<unknown>[] = []
    const init = body === undefined ? { method, ...withCookie(cookie) } : jsonRequest(body, { ...withCookie(cookie), method })
    const response = await app.fetch(new Request(new URL(path, TEST_ORIGIN), init), bindings,
      { waitUntil: (task: Promise<unknown>) => tasks.push(task) } as unknown as ExecutionContext)
    await Promise.all(tasks)
    return response
  }
  const setup = await call('/api/setup', { username: ADMIN_USERNAME, password: ADMIN_PASSWORD, setupSecret })
  expect(setup.status).toBe(201)
  const login = await call('/api/login', { username: ADMIN_USERNAME, password: ADMIN_PASSWORD })
  expect(login.status).toBe(200)
  const admin = login.headers.get('set-cookie')!.split(';')[0]
  const post = (path: string, body: unknown = {}, method = 'POST') => call(root + path, body, method, admin)
  const state = async () => (await call(root, undefined, 'GET', admin)).json<{
    enabled: boolean; events: typeof notificationEvents; targets: Array<{ enabled: number }>; rules: unknown[]
  }>()
  const createPlan = async () => {
    const response = await call('/api/admin/plan-definitions', { name: 'Fixture plan', durationSeconds: 3600 }, 'POST', admin)
    expect(response.status).toBe(201)
  }
  const initial = await state()
  expect(initial.enabled).toBe(false)
  expect(initial.events).toEqual(notificationEvents)
  expect(initial.rules).toEqual([])
  const { channels } = await (await call('/api/admin/notifications/channels', undefined, 'GET', admin))
    .json<{ channels: Array<{ id: string }> }>()
  expect(channels.map(channel => channel.id).sort()).toEqual(['email', 'telegram'])
  await createPlan()

  const connection = await post('/connections', { name: 'Bot', secret_ref: reference })
  expect(connection.status).toBe(201)
  const { id: connectionId } = await connection.json<{ id: string }>()
  expect((await post(`/connections/${connectionId}/verify`)).status).toBe(200)
  const targetPaths: string[] = []
  for (const address of ['-42', '-43']) {
    const target = await post('/targets', { name: address, address, connection_id: connectionId })
    expect(target.status).toBe(201)
    const { id } = await target.json<{ id: string }>()
    const path = '/targets/' + id
    targetPaths.push(path)
    expect((await post(path + '/test')).status).toBe(409)
    expect((await post(path + '/verify')).status).toBe(200)
    expect((await post(path + '/test')).status).toBe(200)
    expect(outbound.pop()).toMatchObject({ chat_id: address, text: 'SubPanel 通知测试' })
  }
  expect((await state()).targets.map(target => target.enabled)).toEqual([0, 0])
  expect((await post('/switch', { enabled: true }, 'PUT')).status).toBe(200)
  await createPlan()
  expect(await db.prepare('SELECT count(*) AS n FROM notification_outbox').first('n')).toBe(0)

  for (const [index, path] of targetPaths.entries()) {
    expect((await post(path, { name: 'Target', address: index === 0 ? '-42' : '-43', connection_id: connectionId, enabled: true }, 'PUT')).status).toBe(200)
    expect((await post(path + '/rules/plan.created', rule, 'PUT')).status).toBe(200)
  }
  expect((await post(targetPaths[0] + '/rules/user.registered', rule, 'PUT')).status).toBe(200)
  expect((await post('/switch', { enabled: false }, 'PUT')).status).toBe(200)
  await createPlan()
  expect(outbound).toHaveLength(0)
  expect((await post('/switch', { enabled: true }, 'PUT')).status).toBe(200)
  await createPlan()
  expect(outbound.map(item => item.chat_id).sort()).toEqual(['-42', '-43'])
  const event = await db.prepare("SELECT id,occurred_at,resource_id FROM activity_events WHERE type='plan.created' ORDER BY rowid DESC LIMIT 1")
    .first<{ id: string; occurred_at: number; resource_id: string }>()
  expect(event).not.toBeNull()
  await enqueueNotification(db, event!.id, event!.occurred_at, {
    type: 'plan.created', actorType: 'admin', resourceId: event!.resource_id, details: { planName: 'private plan name' },
  })
  expect(await db.prepare('SELECT count(*) AS n FROM notification_outbox WHERE event_id=?').bind(event!.id).first('n')).toBe(2)
  expect(await db.prepare("SELECT count(*) AS n FROM notification_outbox WHERE status='sent'").first('n')).toBe(2)

  expect((await call('/api/admin/system/registration', { mode: 'invite' }, 'PUT', admin)).status).toBe(200)
  const invitation = await call('/api/admin/invitations', { type: 'batch', count: 1 }, 'POST', admin)
  const { invitations } = await invitation.json<{ invitations: Array<{ code: string }> }>()
  const invite = invitations[0]
  installCodeCapture()
  // N05: the email OTP is required even with an invite code.
  const sent = await call('/api/register/send-code', { email: 'member@example.com' })
  expect(sent.status).toBe(200)
  const registered = await call('/api/register', {
    username: 'notification-member', password: 'notification member password',
    email: 'member@example.com', inviteCode: invite.code, code: codeForEmail('member@example.com'),
  })
  expect(registered.status).toBe(201)
  expect(outbound).toHaveLength(3)
  expect(outbound[2]).toMatchObject({ chat_id: '-42', text: expect.stringContaining('invite') })
  const snapshot = await db.prepare("SELECT snapshot FROM notification_outbox WHERE event_key='user.registered'").first<string>('snapshot')
  expect(JSON.parse(snapshot!)).toEqual({ version: 1, outcome: 'success', time: expect.any(String), registrationMethod: 'invite' })

  bindings = { ...bindings, [reference]: fixtureBinding() }
  expect((await post(targetPaths[0] + '/test')).status).toBe(409)
  expect((await post(`/connections/${connectionId}/verify`)).status).toBe(200)
  expect((await post(targetPaths[0] + '/test')).status).toBe(409)
  expect((await post(targetPaths[0] + '/verify')).status).toBe(200)
  expect((await post(targetPaths[0], { name: 'Target', address: '-44', connection_id: connectionId }, 'PUT')).status).toBe(200)
  expect((await post(targetPaths[0] + '/test')).status).toBe(409)

  const permissions = [
    'notifications.switch.write', 'notifications.connections.write', 'notifications.connections.verify',
    'notifications.targets.write', 'notifications.targets.verify_or_test', 'notifications.rules.write',
  ]
  const access = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('')
  const grant = crypto.randomUUID()
  const resource = new URL('http://127.0.0.1:49158/mcp')
  const now = Date.now()
  await db.batch([
    db.prepare(`INSERT INTO system_settings(key,value,updated_at) VALUES ('mcp_enabled','true',?)
      ON CONFLICT(key) DO UPDATE SET value='true'`).bind(new Date(now).toISOString()),
    db.prepare(`INSERT INTO mcp_grants (id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
      SELECT ?,id,session_version,'subpanel-sdk-local',?,?, '{"users":"all"}',?,? FROM users WHERE username=?`)
      .bind(grant, resource.href, JSON.stringify(permissions), now + 300_000, now, ADMIN_USERNAME),
    db.prepare('INSERT INTO mcp_tokens(digest,grant_id,kind,expires_at) VALUES (?,?,?,?)')
      .bind(await tokenDigest(access), grant, 'access', now + 300_000),
  ])

  async function auditRows(action: string) {
    const rows = await db.prepare(`SELECT json_extract(detail,'$.source') AS source
      FROM audit_logs WHERE action=? ORDER BY rowid`).bind(action).all<{ source: string }>()
    return rows.results.map(row => row.source)
  }

  async function compare(action: string, path: string, status: number, body: unknown, method: string,
    args: Record<string, unknown>, expected: Record<string, unknown>, mcpExpected = expected, auditAction = action) {
    const before = (await auditRows(auditAction)).length
    const web = await post(path, body, method)
    expect(web.status).toBe(status)
    const webResult = await web.json<Record<string, unknown>>()
    expect(webResult).toEqual(expected)
    expect((await auditRows(auditAction)).slice(before)).toEqual(['web'])

    const response = await app.fetch(new Request(resource, {
      method: 'POST', headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: action, arguments: args } }),
    }), bindings, createExecutionContext())
    expect(response.status).toBe(200)
    const { result } = await response.json<{ result: { isError?: boolean; structuredContent: Record<string, unknown> } }>()
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual(mcpExpected)
    expect((await auditRows(auditAction)).slice(before)).toEqual(['web', 'mcp'])
    return [webResult, result.structuredContent]
  }

  const connectionInput = { name: 'Parity', secret_ref: reference }
  const idResult = { id: expect.any(String) }
  const ok = { ok: true }
  const [webConnection, mcpConnection] = await compare('system_notifications_connections_create', '/connections', 201,
    connectionInput, 'POST', { ...connectionInput, key: crypto.randomUUID() }, idResult)
  const renamed = { ...connectionInput, name: 'Parity renamed' }
  await compare('system_notifications_connections_update', `/connections/${webConnection.id}`, 200,
    renamed, 'PUT', { ...renamed, id: mcpConnection.id }, ok)
  await compare('system_notifications_connections_verify_create', `/connections/${webConnection.id}/verify`, 200,
    {}, 'POST', { id: mcpConnection.id }, ok)
  const targetInput = { name: 'Parity target', address: '-45' }
  const [webTarget, mcpTarget] = await compare('system_notifications_targets_create', '/targets', 201,
    { ...targetInput, connection_id: webConnection.id }, 'POST',
    { ...targetInput, connection_id: mcpConnection.id, key: crypto.randomUUID() }, idResult)
  const webPath = `/targets/${webTarget.id}`
  await compare('system_notifications_targets_update', webPath, 200,
    { ...targetInput, enabled: true, connection_id: webConnection.id }, 'PUT',
    { ...targetInput, id: mcpTarget.id, enabled: true, connection_id: mcpConnection.id }, ok)
  await compare('system_notifications_targets_rules_update', `${webPath}/rules/plan.created`, 200,
    rule, 'PUT', { ...rule, id: mcpTarget.id, event: 'plan.created' }, ok)
  await compare('notification_target_verify_or_test', `${webPath}/verify`, 200,
    {}, 'POST', { id: mcpTarget.id, action: 'verify' }, ok, ok, 'notification_targets_verify')
  const sentBefore = outbound.length
  await compare('notification_target_verify_or_test', `${webPath}/test`, 200,
    {}, 'POST', { id: mcpTarget.id, action: 'test', key: crypto.randomUUID() }, ok,
    { ...ok, id: expect.any(String), status: 'sent', provider: 'telegram' })
  expect(outbound.slice(sentBefore)).toEqual([
    expect.objectContaining({ chat_id: '-45', text: 'SubPanel 通知测试' }),
    expect.objectContaining({ chat_id: '-45', text: 'SubPanel 通知测试' }),
  ])
  await compare('system_notifications_switch_update', '/switch', 200,
    { enabled: false }, 'PUT', { enabled: false }, { enabled: false })
})
