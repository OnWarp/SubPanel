import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, expect, it, vi } from 'vitest'
import { notificationEvents, notificationRuleSchema, renderNotification, validNotificationRule } from '../../../shared/notification-events'
import { app } from '../../../worker/app'
import { getOrCreateCryptoMaterial, randomToken } from '../../../worker/platform/crypto'
import { enqueueNotification } from '../../../worker/notifications/delivery'
import { telegramChannel } from '../../../worker/notifications/telegram'
import { orderedMigrationQueries } from './d1'
import { ADMIN_PASSWORD, ADMIN_USERNAME, jsonRequest, TEST_ORIGIN, withCookie } from './helpers'

const db = env.DB
const root = '/api/admin/system/notifications'
const reference = 'TELEGRAM_BOT_TEST'
const migrations = import.meta.glob('../../../migrations/*.sql', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>
const rule = { enabled: true, mode: 'immediate', outcome: 'success', interval_minutes: 0, time_zone: 'UTC', template: null } as const

afterEach(() => vi.unstubAllGlobals())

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
  expect(tables.results).toEqual(['connections', 'digest_batches', 'outbox', 'rules', 'targets'].map(name => ({ name: 'notification_' + name })))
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
    const response = await call('/api/admin/plan-definitions', { name: 'Fixture plan', nodeGroupIds: [], durationSeconds: 3600 }, 'POST', admin)
    expect(response.status).toBe(201)
  }
  const initial = await state()
  expect(initial.enabled).toBe(false)
  expect(initial.events).toEqual(notificationEvents)
  expect(initial.rules).toEqual([])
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
  const invitation = await call('/api/admin/invites', {}, 'POST', admin)
  const { invite } = await invitation.json<{ invite: { code: string } }>()
  const registered = await call('/api/register', {
    username: 'notification-member', password: 'notification member password',
    email: 'member@example.com', inviteCode: invite.code,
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
})
