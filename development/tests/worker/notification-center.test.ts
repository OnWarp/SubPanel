import { applyD1Migrations, env } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { app } from '../../../worker/app'
import { hashPassword } from '../../../worker/accounts/password'
import { readAccounts } from '../../../worker/accounts/repository'
import { writeAccountsSnapshot as writeAccounts } from '../../../worker/migration/accounts'
import { persistAccountsSnapshot, setUserEmail } from '../../../worker/accounts/d1-repository'
import { sendEmailVerificationCode, setEmailVerificationDeliverer } from '../../../worker/accounts/email'
import { processNotificationDeliveries, backoffDelay } from '../../../worker/notifications/core/delivery'
import { resolvePolicy, readAdminPolicy } from '../../../worker/notifications/core/policy'
import {
  getNotificationEvent, listChannelProviders, listNotificationEvents,
  registerChannelProvider, registerNotificationEvent,
} from '../../../worker/notifications/core/registry'
import { emitNotification } from '../../../worker/notifications/core/service'
import { interpolate, resolveTemplate } from '../../../worker/notifications/core/templates'
import { emptyDatabase, orderedMigrationQueries } from './d1'
import { ADMIN_PASSWORD, ADMIN_USERNAME, jsonRequest, login, resetData, setupAdmin, TEST_ORIGIN } from './helpers'

const NOW = '2026-01-01T00:00:00.000Z'
const migrations = import.meta.glob('../../../migrations/*.sql', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>

// A test-only provider and event: registering them must be enough for them
// to appear in the channel list, the policy matrix and the template APIs,
// without touching any business module.
const transport = { failTimes: 0, retryAfterMs: 0, permanent: false, calls: [] as string[] }
registerChannelProvider({
  id: 'test',
  title: '测试渠道',
  capabilities: { text: true, retryAfter: true },
  async validateConfig() { return [] },
  async resolveRecipient(_env, userId) { return `test:${userId}` },
  render(template, payload) { return { text: interpolate(template.body, payload) } },
  async send(_env, _config, input) {
    transport.calls.push(`${input.deliveryId}:${input.recipient.address}`)
    if (transport.permanent) return { ok: false, permanent: true, error: 'permanent failure' }
    if (transport.retryAfterMs > 0) return { ok: false, retryAfterMs: transport.retryAfterMs, error: 'rate limited' }
    if (transport.failTimes > 0) {
      transport.failTimes -= 1
      return { ok: false, error: 'temporary failure' }
    }
    return { ok: true }
  },
  async test() { return true },
})
registerNotificationEvent({
  id: 'test.ping',
  category: 'test',
  title: '测试事件',
  audience: 'user',
  kind: 'business',
  payloadSchema: z.strictObject({ note: z.string().max(200).optional() }),
  variables: ['time', 'note'],
  defaultTemplate: 'tpl_test_ping_main_zh_v1',
  supportedChannels: ['inapp', 'test', 'email'],
})

let memberId = ''
let adminCookie = ''
let memberCookie = ''
const resendCalls: Array<{ to: string; subject: string }> = []
let resendFails = false

async function seedTestChannel() {
  await env.DB.prepare(`INSERT INTO notification_channels (id, title, enabled, capabilities, config, updated_at)
    VALUES ('test', '测试渠道', 1, '{"text":true,"retryAfter":true}', '{}', ?)`).bind(NOW).run()
  await env.DB.prepare(`INSERT INTO notification_templates (id, event_id, channel_id, locale, version, subject, body, variables, updated_at)
    VALUES ('tpl_test_ping_main_zh_v1', 'test.ping', '*', 'zh-CN', 1, NULL, '测试事件 · {{time}} · {{note}}', '["time","note"]', ?),
           ('tpl_test_ping_test_zh_v1', 'test.ping', 'test', 'zh-CN', 1, NULL, 'ping {{note}}', '["time","note"]', ?)`)
    .bind(NOW, NOW).run()
}

async function createMember(email: string) {
  const accounts = await readAccounts(env)
  const user = {
    id: `usr_${accounts.nextUserId}`, username: 'member', role: 'user' as const, enabled: true,
    password: await hashPassword('member password 123'), sessionVersion: 0, deletedAt: null, createdAt: NOW, updatedAt: NOW,
  }
  const next = { ...accounts, users: [...accounts.users, user], nextUserId: accounts.nextUserId + 1 }
  await writeAccounts(env, next, NOW)
  await persistAccountsSnapshot(env.DB, next)
  await setUserEmail(env.DB, user.id, { email, emailNormalized: email, emailVerifiedAt: NOW }, NOW)
  return user.id
}

async function call(path: string, init: RequestInit = {}, cookie = adminCookie) {
  const headers = new Headers(init.headers)
  if (cookie) headers.set('cookie', cookie)
  const tasks: Promise<unknown>[] = []
  const response = await app.fetch(new Request(new URL(path, TEST_ORIGIN), { ...init, headers }),
    env, { waitUntil: (task: Promise<unknown>) => tasks.push(task) } as unknown as ExecutionContext)
  await Promise.all(tasks)
  return response
}
const get = (path: string, cookie?: string) => call(path, { method: 'GET' }, cookie)
const send = (path: string, body: unknown, method = 'POST', cookie?: string) =>
  call(path, jsonRequest(body, { method }), cookie)
const admin = {
  events: () => get('/api/admin/notifications/events'),
  policies: () => get('/api/admin/notifications/policies'),
  setPolicy: (body: unknown) => send('/api/admin/notifications/policies', body, 'PATCH'),
  channels: () => get('/api/admin/notifications/channels'),
  setChannel: (id: string, body: unknown) => send(`/api/admin/notifications/channels/${id}`, body, 'PATCH'),
  templates: (eventId: string) => get(`/api/admin/notifications/templates/${eventId}`),
  saveTemplate: (eventId: string, body: unknown) => send(`/api/admin/notifications/templates/${eventId}`, body, 'PATCH'),
  preview: (eventId: string, body: unknown) => send(`/api/admin/notifications/templates/${eventId}/preview`, body),
  resetTemplate: (eventId: string, body: unknown) => send(`/api/admin/notifications/templates/${eventId}/reset`, body),
  deliveries: (query = '') => get(`/api/admin/notifications/deliveries${query}`),
  retry: (id: string) => send(`/api/admin/notifications/deliveries/${id}/retry`, {}),
}
const asMember = {
  preferences: () => get('/api/me/notifications/preferences', memberCookie),
  setPreference: (body: unknown) => send('/api/me/notifications/preferences', body, 'PUT', memberCookie),
  inbox: (query = '') => get(`/api/me/notifications/inbox${query}`, memberCookie),
  read: (id: string) => send(`/api/me/notifications/${id}/read`, {}, 'POST', memberCookie),
  readAll: () => send('/api/me/notifications/read-all', {}, 'POST', memberCookie),
}

const deliveries = async (filter = '') => (await env.DB.prepare(`SELECT d.id, d.channel_id, d.status, d.attempts,
  d.next_attempt_at, d.template_version, d.error, n.recipient_id, e.event_key
  FROM notification_deliveries d JOIN notifications n ON n.id=d.notification_id
  JOIN notification_events e ON e.id=n.event_id ${filter} ORDER BY d.id`).all()).results
const notificationsCount = () => env.DB.prepare('SELECT count(*) AS n FROM notifications').first<{ n: number }>('n')
const setChannelEnabled = async (id: string, enabled: boolean, config?: string) =>
  env.DB.prepare('UPDATE notification_channels SET enabled=?, config=COALESCE(?, config), updated_at=? WHERE id=?')
    .bind(enabled ? 1 : 0, config ?? null, NOW, id).run()

const planPayload = { userId: '', planId: crypto.randomUUID(), planName: '测试套餐', expiresAt: Date.now() + 86_400_000 }

beforeEach(async () => {
  await resetData()
  await emptyDatabase(env.DB)
  await applyD1Migrations(env.DB, Object.entries(migrations).sort().map(([path, sql]) => ({
    name: path.split('/').at(-1)!, queries: orderedMigrationQueries(sql),
  })))
  await seedTestChannel()
  await setupAdmin()
  memberId = await createMember('member@example.com')
  planPayload.userId = memberId
  adminCookie = await login(ADMIN_USERNAME, ADMIN_PASSWORD)
  memberCookie = await login('member', 'member password 123')
  transport.failTimes = 0
  transport.retryAfterMs = 0
  transport.permanent = false
  transport.calls.length = 0
  resendCalls.length = 0
  resendFails = false
  const mutable = env as unknown as Record<string, unknown>
  mutable.RESEND_API_KEY = 're_test_key'
  mutable.MAIL_FROM = 'noreply@example.com'
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
    if (String(url).includes('api.resend.com')) {
      const body = JSON.parse(String(init?.body)) as { to: string; subject: string }
      resendCalls.push({ to: body.to, subject: body.subject })
      return resendFails ? Response.json({ message: 'boom' }, { status: 500 }) : Response.json({ id: 'mail_1' })
    }
    throw new Error(`Unexpected outbound request: ${String(url)}`)
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  setEmailVerificationDeliverer(null)
  const mutable = env as unknown as Record<string, unknown>
  delete mutable.RESEND_API_KEY
  delete mutable.MAIL_FROM
})

describe('unified notification center P1 core', () => {
  it('registers events and providers so they appear in the matrix without business-module changes', async () => {
    expect(listChannelProviders().map(p => p.id).sort()).toEqual(['email', 'inapp', 'telegram', 'test'])
    expect(getNotificationEvent('test.ping')?.title).toBe('测试事件')
    expect(listNotificationEvents().map(e => e.id)).toEqual(expect.arrayContaining([
      'plan.created', 'user.registered', 'user_plan.assigned', 'user_plan.redeemed',
      'user_plan.revoked', 'user_plan.expiring', 'account.verification', 'account.password_reset', 'test.ping',
    ]))
    const response = await admin.events()
    expect(response.status).toBe(200)
    const { events } = await response.json<{ events: Array<{ id: string; kind: string; policies: Array<{ channelId: string; priority: string; source: string }> }> }>()
    const ping = events.find(event => event.id === 'test.ping')!
    expect(ping.policies.map(p => p.channelId).sort()).toEqual(['email', 'telegram', 'test'])
    expect(events.flatMap(event => event.policies.map(policy => policy.channelId))).not.toContain('inapp')
    const { policies } = await (await admin.policies()).json<{ policies: Array<{ channelId: string }> }>()
    expect(policies.map(policy => policy.channelId)).not.toContain('inapp')
    const { channels } = await (await admin.channels()).json<{ channels: Array<{ id: string }> }>()
    expect(channels.map(channel => channel.id).sort()).toEqual(['email', 'telegram', 'test'])
    // No administrator row: business events default to `optional`, so the
    // four-mode matrix is gone from the API surface.
    expect(ping.policies.every(p => p.priority === 'optional' && p.source === 'default')).toBe(true)
    const assigned = events.find(event => event.id === 'user_plan.assigned')!
    expect(assigned.policies).toEqual(expect.arrayContaining([
      { channelId: 'email', priority: 'optional', source: 'custom' },
    ]))
    const verification = events.find(event => event.id === 'account.verification')!
    expect(verification.policies.every(p => p.priority === 'required')).toBe(true)
    // Admin-only surface is guarded.
    expect((await get('/api/admin/notifications/events', memberCookie)).status).toBe(403)
  })

  it('reuses the event after the first recipient batch aborts', async () => {
    const input = {
      eventKey: 'user_plan.assigned', idempotencyKey: 'event-only', payload: planPayload,
      recipients: [{ type: 'user' as const, userId: memberId }],
    }
    await env.DB.prepare(`CREATE TRIGGER reject_delivery BEFORE INSERT ON notification_deliveries
      BEGIN SELECT RAISE(ABORT,'delivery failure'); END`).run()
    try {
      await expect(emitNotification(env, input)).rejects.toThrow()
      expect(await notificationsCount()).toBe(0)
    } finally {
      await env.DB.prepare('DROP TRIGGER reject_delivery').run()
    }
    const replay = await emitNotification(env, input)
    expect(replay.created).toBe(false)
    expect(replay.notificationIds).toHaveLength(1)
    expect(replay.deliveryIds).toHaveLength(1)
    await expect(emitNotification(env, { ...input, payload: { ...planPayload, planName: 'changed' } }))
      .rejects.toThrow('NOTIFICATION_IDEMPOTENCY_CONFLICT')
  })

  it('D1 regression repairs interrupted fanout on concurrent replay', async () => {
    const input = {
      eventKey: 'user_plan.assigned', idempotencyKey: 'partial', payload: planPayload,
      recipients: [{ type: 'user' as const, userId: memberId }],
    }
    const first = await emitNotification(env, input)
    expect(first.deliveryIds).toHaveLength(1)
    await env.DB.prepare('DELETE FROM notification_deliveries WHERE id=?').bind(first.deliveryIds[0]).run()
    const retries = await Promise.all([emitNotification(env, input), emitNotification(env, input)])
    expect(await deliveries()).toHaveLength(1)
    expect(retries[0].notificationIds).toEqual(first.notificationIds)
    expect(retries[0].deliveryIds).toEqual(retries[1].deliveryIds)
  })

  it('emits idempotently and fans out one notification into per-channel deliveries', async () => {
    await setChannelEnabled('email', true)
    // Optional combinations deliver only once the user opts in (default off).
    expect((await asMember.setPreference({ eventId: 'user_plan.assigned', channelId: 'email', mode: 'opt_in' })).status).toBe(200)
    const first = await emitNotification(env, {
      eventKey: 'user_plan.assigned', idempotencyKey: 'assign-1', payload: planPayload,
      recipients: [{ type: 'user', userId: memberId }],
    })
    expect(first.created).toBe(true)
    expect(first.notificationIds).toHaveLength(1)
    expect(first.deliveryIds).toHaveLength(2)
    const replay = await emitNotification(env, {
      eventKey: 'user_plan.assigned', idempotencyKey: 'assign-1', payload: planPayload,
      recipients: [{ type: 'user', userId: memberId }],
    })
    expect(replay.created).toBe(false)
    expect(replay.eventId).toBe(first.eventId)
    expect(await notificationsCount()).toBe(1)
    expect((await deliveries()).map(d => d.channel_id).sort()).toEqual(['email', 'inapp'])

    const summary = await processNotificationDeliveries(env, { baseBackoffMs: 1 })
    expect(summary).toMatchObject({ sent: 2, failed: 0, skipped: 0 })
    expect((await deliveries()).every(d => d.status === 'sent')).toBe(true)
    expect(resendCalls).toEqual([{ to: 'member@example.com', subject: '已发放套餐：测试套餐' }])

    const inbox = await asMember.inbox()
    const inboxBody = await inbox.json<{ items: Array<{ id: string; event_key: string; read: number }>; unreadCount: number }>()
    expect(inboxBody.unreadCount).toBe(1)
    expect(inboxBody.items).toHaveLength(1)
    expect(inboxBody.items[0].event_key).toBe('user_plan.assigned')
    expect((await asMember.read(inboxBody.items[0].id)).status).toBe(200)
    const after = await (await asMember.inbox()).json<{ items: Array<{ read: number }>; unreadCount: number }>()
    expect(after.items[0].read).toBe(1)
    expect(after.unreadCount).toBe(0)
    expect((await asMember.read(crypto.randomUUID())).status).toBe(404)
  })

  it('adds optional email delivery alongside automatic in-app delivery', async () => {
    await emitNotification(env, { eventKey: 'user_plan.redeemed', idempotencyKey: 'redeem-1', payload: planPayload, recipients: [{ type: 'user', userId: memberId }] })
    expect((await deliveries()).map(d => d.channel_id)).toEqual(['inapp'])
    await setChannelEnabled('email', true)
    await asMember.setPreference({ eventId: 'user_plan.redeemed', channelId: 'email', mode: 'opt_in' })
    await emitNotification(env, { eventKey: 'user_plan.redeemed', idempotencyKey: 'redeem-2', payload: planPayload, recipients: [{ type: 'user', userId: memberId }] })
    expect((await deliveries()).map(d => d.channel_id).sort()).toEqual(['email', 'inapp', 'inapp'])
  })

  it('rejects in-app channel, policy and preference writes', async () => {
    expect((await admin.setChannel('inapp', { enabled: false })).status).toBe(422)
    for (const priority of ['optional', 'disabled', 'required']) {
      expect((await admin.setPolicy({ eventId: 'user_plan.revoked', channelId: 'inapp', priority })).status).toBe(422)
    }
    for (const mode of ['opt_in', 'opt_out']) {
      expect((await asMember.setPreference({ eventId: 'user_plan.revoked', channelId: 'inapp', mode })).status).toBe(409)
    }
  })

  it('resolves email priorities: optional default-off, user opt-in, required lock, admin disabled', async () => {
    await setChannelEnabled('email', true)
    const event = getNotificationEvent('user_plan.revoked')!
    // Optional email delivery starts after the user opts in.
    await emitNotification(env, { eventKey: 'user_plan.revoked', idempotencyKey: 'rev-0', payload: planPayload, recipients: [{ type: 'user', userId: memberId }] })
    expect(await deliveries("WHERE d.channel_id='email'")).toHaveLength(0)
    expect((await asMember.setPreference({ eventId: 'user_plan.revoked', channelId: 'email', mode: 'opt_in' })).status).toBe(200)
    await emitNotification(env, { eventKey: 'user_plan.revoked', idempotencyKey: 'rev-2', payload: planPayload, recipients: [{ type: 'user', userId: memberId }] })
    expect((await deliveries("WHERE d.channel_id='email'")).map(d => d.status)).toEqual(['queued'])
    // required: delivered even when the user opted out.
    await asMember.setPreference({ eventId: 'user_plan.revoked', channelId: 'email', mode: 'opt_out' })
    await admin.setPolicy({ eventId: 'user_plan.revoked', channelId: 'email', priority: 'required' })
    expect((await resolvePolicy(env.DB, event, 'email', memberId)).deliver).toBe(true)
    await emitNotification(env, { eventKey: 'user_plan.revoked', idempotencyKey: 'rev-3', payload: planPayload, recipients: [{ type: 'user', userId: memberId }] })
    expect((await deliveries("WHERE d.channel_id='email' AND d.status='queued'"))).toHaveLength(2)
    // A locked required combination refuses user writes.
    expect((await asMember.setPreference({ eventId: 'user_plan.revoked', channelId: 'email', mode: 'opt_in' })).status).toBe(409)
    // Old four-mode values are rejected with 400.
    expect((await admin.setPolicy({ eventId: 'user_plan.revoked', channelId: 'email', mode: 'opt_in' })).status).toBe(400)
    expect((await admin.setPolicy({ eventId: 'user_plan.revoked', channelId: 'email', mode: 'opt_out' })).status).toBe(400)
    // channel global switch off: nothing is delivered.
    await setChannelEnabled('email', false)
    expect((await resolvePolicy(env.DB, event, 'email', memberId)).reason).toBe('channel_disabled')
    await setChannelEnabled('email', true)
    // admin disabled: user API refuses changes and pending tasks are cancelled.
    const queued = await deliveries("WHERE d.channel_id='email' AND d.status='queued'")
    expect(queued.length).toBeGreaterThan(0)
    const patch = await admin.setPolicy({ eventId: 'user_plan.revoked', channelId: 'email', priority: 'disabled' })
    expect(patch.status).toBe(200)
    expect((await asMember.setPreference({ eventId: 'user_plan.revoked', channelId: 'email', mode: 'opt_in' })).status).toBe(409)
    expect((await deliveries("WHERE d.channel_id='email' AND d.status='queued'")).length).toBe(0)
    expect((await deliveries("WHERE d.channel_id='email' AND d.status='cancelled'")).length).toBe(queued.length)
    const before = (await deliveries("WHERE d.channel_id='email' AND e.event_key='user_plan.revoked'")).length
    await emitNotification(env, { eventKey: 'user_plan.revoked', idempotencyKey: 'rev-4', payload: planPayload, recipients: [{ type: 'user', userId: memberId }] })
    expect((await deliveries("WHERE d.channel_id='email' AND e.event_key='user_plan.revoked'")).length).toBe(before)
    // transactional policy is not editable through the matrix.
    expect((await admin.setPolicy({ eventId: 'account.verification', channelId: 'email', priority: 'disabled' })).status).toBe(422)
  })

  it('isolates channels: email failure never blocks inapp, with backoff, Retry-After, lease recovery and max attempts', async () => {
    await setChannelEnabled('email', true)
    await setChannelEnabled('test', true, '{"maxAttempts":3}')
    await admin.setPolicy({ eventId: 'test.ping', channelId: 'test', priority: 'optional' })
    for (const channelId of ['email', 'test']) {
      expect((await asMember.setPreference({ eventId: 'test.ping', channelId, mode: 'opt_in' })).status).toBe(200)
    }
    resendFails = true
    transport.failTimes = 1
    const emitted = await emitNotification(env, { eventKey: 'test.ping', idempotencyKey: 'ping-1', payload: { note: 'hi' }, recipients: [{ type: 'user', userId: memberId }] })
    expect(emitted.deliveryIds).toHaveLength(3)
    const now = Date.now()
    const summary = await processNotificationDeliveries(env, { now, baseBackoffMs: 1000, maxBackoffMs: 5000 })
    // inapp succeeds; email (fetch 500) and test (temporary failure) retry.
    expect(summary.sent).toBe(1)
    expect(summary.retry).toBe(2)
    let rows = await deliveries()
    const inapp = rows.find(d => d.channel_id === 'inapp')!
    const email = rows.find(d => d.channel_id === 'email')!
    const test = rows.find(d => d.channel_id === 'test')!
    expect(inapp.status).toBe('sent')
    expect(email.status).toBe('retry_wait')
    expect(email.next_attempt_at).toBeGreaterThan(now)
    expect(test.status).toBe('retry_wait')
    expect(resendCalls.length).toBe(1)
    // Retry-After hint wins over the backoff schedule.
    transport.retryAfterMs = 60_000
    transport.failTimes = 0
    const now2 = Math.max(email.next_attempt_at, test.next_attempt_at)
    const limited = await processNotificationDeliveries(env, { now: now2, baseBackoffMs: 1000 })
    expect(limited.retry).toBe(2)
    rows = await deliveries()
    const limitedTest = rows.find(d => d.channel_id === 'test')!
    expect(limitedTest.status).toBe('retry_wait')
    expect(limitedTest.next_attempt_at).toBe(now2 + 60_000)
    // Exhausting max attempts lands in failed and is retryable by an admin.
    transport.retryAfterMs = 0
    transport.failTimes = 99
    await processNotificationDeliveries(env, { now: limitedTest.next_attempt_at, baseBackoffMs: 1 })
    const exhausted = (await deliveries()).find(d => d.channel_id === 'test')!
    expect(exhausted.status).toBe('failed')
    expect(exhausted.attempts).toBe(3)
    expect((await admin.retry(exhausted.id)).status).toBe(200)
    transport.failTimes = 0
    const retried = await processNotificationDeliveries(env, { now: exhausted.next_attempt_at, baseBackoffMs: 1 })
    expect(retried.sent).toBe(1)
    expect((await deliveries()).find(d => d.channel_id === 'test')!.status).toBe('sent')
    // Lease recovery: a crashed consumer's row falls back and is redelivered.
    const crashed = (await deliveries()).find(d => d.channel_id === 'email')!
    await env.DB.prepare(`UPDATE notification_deliveries SET status='processing', lease_until=?, next_attempt_at=0, attempts=1 WHERE id=?`)
      .bind(Date.now() - 1, crashed.id).run()
    resendFails = false
    const recovered = await processNotificationDeliveries(env, { baseBackoffMs: 1 })
    expect(recovered.sent).toBe(1)
    expect((await deliveries()).find(d => d.channel_id === 'email')!.status).toBe('sent')
    // Attempt history is recorded per delivery.
    const attempts = await env.DB.prepare('SELECT count(*) AS n FROM notification_delivery_attempts WHERE delivery_id=?')
      .bind(exhausted.id).first<{ n: number }>('n')
    expect(attempts).toBe(4)
  })

  it('pins template versions per delivery and inherits main-template edits only where no override exists', async () => {
    await setChannelEnabled('email', true)
    await asMember.setPreference({ eventId: 'user_plan.assigned', channelId: 'email', mode: 'opt_in' })
    const first = await emitNotification(env, { eventKey: 'user_plan.assigned', idempotencyKey: 'tpl-1', payload: planPayload, recipients: [{ type: 'user', userId: memberId }] })
    const pinnedV1 = (await deliveries()).map(d => d.template_version)
    expect(pinnedV1).toEqual([1, 1])
    // Edit the main template: inheriting channels (inapp) move to the new version.
    const save = await admin.saveTemplate('user_plan.assigned', { body: '新主模板 {{planName}}' })
    expect(save.status).toBe(200)
    const second = await emitNotification(env, { eventKey: 'user_plan.assigned', idempotencyKey: 'tpl-2', payload: planPayload, recipients: [{ type: 'user', userId: memberId }] })
    expect(second.created).toBe(true)
    const latestInapp = (await deliveries()).filter(d => !first.deliveryIds.includes(d.id) && d.channel_id === 'inapp').pop()!
    expect(latestInapp.template_version).toBe(2)
    // A channel override only affects its own channel.
    await admin.saveTemplate('user_plan.assigned', { channelId: 'email', subject: '覆盖主题 {{planName}}', body: '覆盖正文 {{planName}}' })
    await emitNotification(env, { eventKey: 'user_plan.assigned', idempotencyKey: 'tpl-3', payload: planPayload, recipients: [{ type: 'user', userId: memberId }] })
    const third = await deliveries(`WHERE e.idempotency_key='tpl-3'`)
    expect(third.find(d => d.channel_id === 'email')!.template_version).toBe(2)
    expect(third.find(d => d.channel_id === 'inapp')!.template_version).toBe(2)
    await processNotificationDeliveries(env, { baseBackoffMs: 1 })
    expect(resendCalls.at(-1)!.subject).toBe('覆盖主题 测试套餐')
    // Unknown variables and unsafe links are rejected at save time.
    const bad = await admin.saveTemplate('user_plan.assigned', { body: '坏变量 {{nope}}' })
    expect(bad.status).toBe(422)
    expect((await bad.json<{ error: { code: string } }>()).error.code).toBe('TEMPLATE_INVALID')
    const badLink = await admin.saveTemplate('user_plan.assigned', { body: '[x](javascript:alert(1))' })
    expect(badLink.status).toBe(422)
    // Preview renders with sample values.
    const preview = await admin.preview('user_plan.assigned', { body: '你好 {{planName}}', values: { planName: '预览套餐' } })
    const previewBody = await preview.json<{ ok: boolean; rendered: { text: string; html: string } }>()
    expect(previewBody.ok).toBe(true)
    expect(previewBody.rendered.text).toBe('你好 预览套餐')
    expect(previewBody.rendered.html).toContain('你好 预览套餐')
    // Reset restores the seeded content as a new version.
    const reset = await admin.resetTemplate('user_plan.assigned', { channelId: 'email' })
    expect(reset.status).toBe(200)
    const templates = await (await admin.templates('user_plan.assigned')).json<{ templates: Array<{ channel_id: string; version: number; body: string }> }>()
    const emailRows = templates.templates.filter(t => t.channel_id === 'email')
    const resetRow = emailRows.find(t => t.version === 3)!
    expect(resetRow.body).toBe('管理员已向你发放套餐「{{planName}}」。{{expiresAt}}')
    // Field-level inheritance across locales.
    await env.DB.prepare(`INSERT INTO notification_templates (id, event_id, channel_id, locale, version, subject, body, variables, updated_at)
      VALUES ('tpl_en', 'user_plan.assigned', '*', 'en', 1, NULL, 'EN body {{planName}}', '["time","planId","planName","expiresAt"]', ?)`).bind(NOW).run()
    const resolved = await resolveTemplate(env.DB, 'user_plan.assigned', 'email', 'en')
    expect(resolved!.body).toBe('EN body {{planName}}')
    expect(resolved!.subject).toBe('已发放套餐：{{planName}}')
  })

  it('keeps transactional mail working when optional email notifications are off', async () => {
    await setChannelEnabled('email', true)
    // Optional combinations are off by default without any preference row.
    const delivered = await emitNotification(env, { eventKey: 'account.verification', idempotencyKey: 'ver-1', payload: { userId: memberId, username: 'member', code: '123456', purpose: 'register' }, recipients: [{ type: 'user', userId: memberId }] })
    expect(delivered.deliveryIds).toHaveLength(1)
    const ordinary = await emitNotification(env, { eventKey: 'user_plan.assigned', idempotencyKey: 'ver-2', payload: planPayload, recipients: [{ type: 'user', userId: memberId }] })
    expect(ordinary.deliveryIds).toHaveLength(1)
    expect((await deliveries('WHERE e.event_key="user_plan.assigned"')).map(row => row.channel_id)).toEqual(['inapp'])
    const summary = await processNotificationDeliveries(env, { baseBackoffMs: 1 })
    expect(summary.sent).toBe(2)
    expect(resendCalls.at(-1)!.to).toBe('member@example.com')
    // The legacy verification-code flow is untouched and still delivers.
    const captured: string[] = []
    setEmailVerificationDeliverer(async message => { captured.push(message.code) })
    await sendEmailVerificationCode({ to: 'member@example.com', code: '654321', username: 'member', purpose: 'reset_password' })
    expect(captured).toEqual(['654321'])
  })

  it('paginates and filters the admin deliveries list and user preferences view', async () => {
    await setChannelEnabled('email', true)
    await setChannelEnabled('test', true)
    await admin.setPolicy({ eventId: 'test.ping', channelId: 'test', priority: 'optional' })
    for (const channelId of ['email', 'test']) {
      await asMember.setPreference({ eventId: 'test.ping', channelId, mode: 'opt_in' })
    }
    for (let index = 0; index < 3; index += 1) {
      await emitNotification(env, { eventKey: 'test.ping', idempotencyKey: `page-${index}`, payload: { note: String(index) }, recipients: [{ type: 'user', userId: memberId }] })
    }
    const page1 = await (await admin.deliveries('?page=1&pageSize=4')).json<{ items: unknown[]; total: number; page: number }>()
    expect(page1.total).toBe(9)
    expect(page1.items).toHaveLength(4)
    const page2 = await (await admin.deliveries('?page=2&pageSize=4')).json<{ items: unknown[] }>()
    expect(page2.items).toHaveLength(4)
    const page3 = await (await admin.deliveries('?page=3&pageSize=4')).json<{ items: unknown[] }>()
    expect(page3.items).toHaveLength(1)
    const filtered = await (await admin.deliveries('?status=queued&channelId=test')).json<{ items: Array<{ channel_id: string }>; total: number }>()
    expect(filtered.total).toBe(3)
    expect(filtered.items.every(item => item.channel_id === 'test')).toBe(true)
    const byEvent = await (await admin.deliveries('?eventId=test.ping')).json<{ total: number }>()
    expect(byEvent.total).toBe(9)
    const prefs = await (await asMember.preferences()).json<{ items: Array<{ eventId: string; channelId: string; priority: string; canEdit: boolean; effective: string }> }>()
    expect(prefs.items.length).toBeGreaterThan(0)
    expect(prefs.items.every(item => typeof item.canEdit === 'boolean')).toBe(true)
    // Optional combos default to off until the user opts in.
    expect(prefs.items.map(item => item.channelId)).not.toContain('inapp')
    const assignedEmail = prefs.items.find(item => item.eventId === 'user_plan.assigned' && item.channelId === 'email')!
    expect(assignedEmail.effective).toBe('off')
    expect(assignedEmail.priority).toBe('optional')
    expect((await asMember.setPreference({ eventId: 'user_plan.assigned', channelId: 'email', mode: 'opt_in' })).status).toBe(200)
    const optedIn = await (await asMember.preferences()).json<{ items: Array<{ eventId: string; channelId: string; effective: string }> }>()
    expect(optedIn.items.find(item => item.eventId === 'user_plan.assigned' && item.channelId === 'email')!.effective).toBe('on')
    // A disabled combo is hidden from the user matrix and the write path
    // refuses it as well.
    await admin.setPolicy({ eventId: 'user_plan.assigned', channelId: 'email', priority: 'disabled' })
    const prefsAfter = await (await asMember.preferences()).json<{ items: Array<{ eventId: string; channelId: string; canEdit: boolean; effective: string }> }>()
    expect(prefsAfter.items.find(item => item.eventId === 'user_plan.assigned' && item.channelId === 'email')).toBeUndefined()
    expect((await readAdminPolicy(env.DB, 'user_plan.assigned', 'email')).valueOf()).toBe('disabled')
  })

  it('computes exponential backoff with jitter', () => {
    expect(backoffDelay(1, 1000, 30_000, () => 0)).toBe(500)
    expect(backoffDelay(2, 1000, 30_000, () => 0)).toBe(1000)
    expect(backoffDelay(3, 1000, 30_000, () => 1)).toBe(4000)
    expect(backoffDelay(10, 1000, 30_000, () => 1)).toBe(30_000)
  })
})
