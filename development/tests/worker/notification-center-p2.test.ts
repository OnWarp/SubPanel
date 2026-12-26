import { applyD1Migrations, env } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../../worker/app'
import { hashPassword } from '../../../worker/accounts/password'
import { readAccounts } from '../../../worker/accounts/repository'
import { writeAccountsSnapshot as writeAccounts } from '../../../worker/migration/accounts'
import { persistAccountsSnapshot, setUserEmail } from '../../../worker/accounts/d1-repository'
import { emitNotification } from '../../../worker/notifications/core/service'
import { processNotificationDeliveries } from '../../../worker/notifications/core/delivery'
import { setAdminPolicy } from '../../../worker/notifications/core/policy'
import policyPriorityDownSql from '../../../migrations/down/0064_notification_policy_priority.down.sql?raw'
import { deliverUserMail, enqueueUserMail, saveUserMailOptOut } from '../../../worker/notifications/user-mail'
import { expiryReminders } from '../../../worker/admin/service'
import { emptyDatabase, orderedMigrationQueries } from './d1'
import { ADMIN_PASSWORD, ADMIN_USERNAME, jsonRequest, login, resetData, setupAdmin, TEST_ORIGIN } from './helpers'

// P2: producer switch (legacy/shadow/unified), shadow decision log, inbox
// visibility, the migrated preference source, and the 0062 data migration.

const NOW = '2026-01-01T00:00:00.000Z'
const migrations = import.meta.glob('../../../migrations/*.sql', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>
const migrationEntries = Object.entries(migrations).sort().map(([path, sql]) => ({
  name: path.split('/').at(-1)!, queries: orderedMigrationQueries(sql),
}))

let memberId = ''
let adminCookie = ''
let memberCookie = ''
const resendCalls: Array<{ to: string; subject: string }> = []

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
  producerModes: () => get('/api/admin/notifications/producer-modes'),
  setProducerMode: (body: unknown) => send('/api/admin/notifications/producer-modes', body, 'PATCH'),
  shadowMismatches: () => get('/api/admin/notifications/shadow/mismatches'),
  setPolicy: (body: unknown) => send('/api/admin/notifications/policies', body, 'PATCH'),
}
const asMember = {
  bindings: () => get('/api/me/notifications/bindings', memberCookie),
  locale: () => get('/api/me/notifications/locale', memberCookie),
  setLocale: (body: unknown) => send('/api/me/notifications/locale', body, 'PUT', memberCookie),
  preferences: () => get('/api/me/notifications/preferences', memberCookie),
  setPreference: (body: unknown) => send('/api/me/notifications/preferences', body, 'PUT', memberCookie),
  inbox: (query = '') => get(`/api/me/notifications/inbox${query}`, memberCookie),
  mailView: () => get('/api/me/mail-preferences', memberCookie),
  saveMailOptOut: (optOut: string[]) => send('/api/me/mail-preferences', { optOut }, 'PUT', memberCookie),
}

const setChannelEnabled = (id: string, enabled: boolean) =>
  env.DB.prepare('UPDATE notification_channels SET enabled=?, updated_at=? WHERE id=?')
    .bind(enabled ? 1 : 0, NOW, id).run()
const setUserMailSettings = async (enabled: boolean, items: string[]) => {
  await env.DB.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES
    ('user_settings.user_mail_enabled', ?, ?), ('user_settings.user_mail_items', ?, ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`)
    .bind(JSON.stringify(enabled), NOW, JSON.stringify(items), NOW).run()
}
const activityEvent = (type: string, userId: string, planName: string) => ({
  type, actorId: 'admin', actorType: 'admin' as const, subjectUserId: userId,
  resourceType: 'user_plan' as const, details: { planName, expiresAt: Date.now() + 86_400_000 },
})

beforeEach(async () => {
  await resetData()
  await emptyDatabase(env.DB)
  await applyD1Migrations(env.DB, migrationEntries)
  await setupAdmin()
  memberId = await createMember('member@example.com')
  adminCookie = await login(ADMIN_USERNAME, ADMIN_PASSWORD)
  memberCookie = await login('member', 'member password 123')
  resendCalls.length = 0
  const mutable = env as unknown as Record<string, unknown>
  mutable.RESEND_API_KEY = 're_test_key'
  mutable.MAIL_FROM = 'noreply@example.com'
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
    if (String(url).includes('api.resend.com')) {
      const body = JSON.parse(String(init?.body)) as { to: string; subject: string }
      resendCalls.push({ to: body.to, subject: body.subject })
      return Response.json({ id: 'mail_1' })
    }
    throw new Error(`Unexpected outbound request: ${String(url)}`)
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  const mutable = env as unknown as Record<string, unknown>
  delete mutable.RESEND_API_KEY
  delete mutable.MAIL_FROM
})

describe('unified notification center P2 producer switch', () => {
  it('seeds shadow mode for the migrated mail producers and lists them with stats', async () => {
    const modes = await (await admin.producerModes()).json<{ modes: Array<{ eventKey: string; channelId: string; mode: string; shadowTotal: number }> }>()
    expect(modes.modes.map(m => `${m.eventKey}:${m.channelId}:${m.mode}`).sort()).toEqual([
      // 0065 additionally seeds the admin Telegram chain producers (P4).
      'plan.created:telegram:shadow',
      'subscription.expiring:email:shadow',
      'user.registered:telegram:shadow',
      'user_plan.assigned:email:shadow',
      'user_plan.expiring:email:shadow',
      'user_plan.redeemed:email:shadow',
      'user_plan.revoked:email:shadow',
    ])
    expect(modes.modes.every(m => m.shadowTotal === 0)).toBe(true)
  })

  it('records shadow decisions without unified sends while legacy stays the only sender', async () => {
    await setUserMailSettings(true, ['user_plan.assigned'])
    const occurrence = crypto.randomUUID()
    await enqueueUserMail(env.DB, occurrence, Date.now(), activityEvent('user_plan.assigned', memberId, '测试套餐') as never)
    // Legacy pipeline enqueued the real send.
    const legacy = await env.DB.prepare('SELECT user_id, item, status FROM user_mail_outbox').all()
    expect(legacy.results).toHaveLength(1)
    expect(legacy.results[0]).toMatchObject({ user_id: memberId, item: 'user_plan.assigned', status: 'pending' })
    // Shadow decision recorded, unified side never queued a delivery.
    const shadow = await env.DB.prepare('SELECT * FROM notification_shadow_decisions').first<{
      occurrence_key: string; event_key: string; legacy_decision: string; legacy_reason: string
      unified_decision: string; unified_reason: string; match: number
    }>()
    expect(shadow).toMatchObject({
      event_key: 'user_plan.assigned', legacy_decision: 'send', legacy_reason: 'ok',
      unified_decision: 'skip', unified_reason: 'channel_disabled', match: 0,
    })
    expect(await env.DB.prepare('SELECT count(*) AS n FROM notification_deliveries').first<number>('n')).toBe(0)
    // The unified decision flips once the channel is enabled, but the priority
    // model keeps optional combos off until the user opts in: a visible
    // mismatch for review (legacy still sends under its own semantics).
    await setChannelEnabled('email', true)
    await enqueueUserMail(env.DB, crypto.randomUUID(), Date.now(), activityEvent('user_plan.assigned', memberId, '测试套餐') as never)
    const pendingOptIn = await env.DB.prepare('SELECT legacy_decision, unified_decision, unified_reason, match FROM notification_shadow_decisions').all<{
      legacy_decision: string; unified_decision: string; unified_reason: string; match: number
    }>()
    expect(pendingOptIn.results.at(-1)).toMatchObject({
      legacy_decision: 'send', unified_decision: 'skip', unified_reason: 'not_opted_in', match: 0,
    })
    expect(await env.DB.prepare('SELECT count(*) AS n FROM notification_deliveries').first<number>('n')).toBe(0)
    // Once the user opts in the decisions match again.
    expect((await asMember.setPreference({ eventId: 'user_plan.assigned', channelId: 'email', mode: 'opt_in' })).status).toBe(200)
    await enqueueUserMail(env.DB, crypto.randomUUID(), Date.now(), activityEvent('user_plan.assigned', memberId, '测试套餐') as never)
    const rows = await env.DB.prepare('SELECT legacy_decision, unified_decision, match FROM notification_shadow_decisions').all()
    expect(rows.results.at(-1)).toMatchObject({ legacy_decision: 'send', unified_decision: 'send', match: 1 })
    expect(await env.DB.prepare('SELECT count(*) AS n FROM notification_deliveries').first<number>('n')).toBe(0)
    // A unified policy denial is visible as a mismatch for review.
    await admin.setPolicy({ eventId: 'user_plan.assigned', channelId: 'email', priority: 'disabled' })
    await enqueueUserMail(env.DB, crypto.randomUUID(), Date.now(), activityEvent('user_plan.assigned', memberId, '测试套餐') as never)
    const mismatches = await (await admin.shadowMismatches()).json<{ mismatches: Array<{ eventKey: string; unifiedReason: string | null }> }>()
    expect(mismatches.mismatches.length).toBeGreaterThan(0)
    expect(mismatches.mismatches.some(m => m.eventKey === 'user_plan.assigned' && m.unifiedReason === 'policy_disabled')).toBe(true)
  })

  it('switches a producer to unified: single send through the unified outbox, no legacy row', async () => {
    await setChannelEnabled('email', true)
    await setUserMailSettings(true, ['user_plan.assigned'])
    // The unified pipeline honours the priority model: opt in first.
    expect((await asMember.setPreference({ eventId: 'user_plan.assigned', channelId: 'email', mode: 'opt_in' })).status).toBe(200)
    const before = await admin.setProducerMode({ eventKey: 'user_plan.assigned', channelId: 'email', mode: 'unified' })
    expect(before.status).toBe(200)
    const occurrence = crypto.randomUUID()
    await enqueueUserMail(env.DB, occurrence, Date.now(), activityEvent('user_plan.assigned', memberId, '测试套餐') as never)
    expect(await env.DB.prepare('SELECT count(*) AS n FROM user_mail_outbox').first<number>('n')).toBe(0)
    const deliveries = await env.DB.prepare(`SELECT d.id, d.channel_id, d.status, e.event_key FROM notification_deliveries d
      JOIN notifications n ON n.id=d.notification_id JOIN notification_events e ON e.id=n.event_id`).all()
    // In-app is always on: the unified emit queues email plus in-app.
    expect(deliveries.results).toHaveLength(2)
    expect(deliveries.results).toEqual(expect.arrayContaining([
      expect.objectContaining({ channel_id: 'email', status: 'queued', event_key: 'user_plan.assigned' }),
      expect.objectContaining({ channel_id: 'inapp', status: 'queued', event_key: 'user_plan.assigned' }),
    ]))
    const inbox = await (await asMember.inbox()).json<{ total: number }>()
    expect(inbox.total).toBe(1)
    await processNotificationDeliveries(env)
    expect(resendCalls).toEqual([{ to: 'member@example.com', subject: '已发放套餐：测试套餐' }])
    // Replay of the same occurrence is idempotent: no second mail.
    await enqueueUserMail(env.DB, occurrence, Date.now(), activityEvent('user_plan.assigned', memberId, '测试套餐') as never)
    await processNotificationDeliveries(env)
    expect(resendCalls).toHaveLength(1)
    // Rollback: back to legacy the next occurrence enqueues the legacy row only.
    await admin.setProducerMode({ eventKey: 'user_plan.assigned', channelId: 'email', mode: 'legacy' })
    await enqueueUserMail(env.DB, crypto.randomUUID(), Date.now(), activityEvent('user_plan.assigned', memberId, '测试套餐') as never)
    expect(await env.DB.prepare('SELECT count(*) AS n FROM user_mail_outbox').first<number>('n')).toBe(1)
    expect(resendCalls).toHaveLength(1)
  })

  it('refuses unified mode while the channel is disabled', async () => {
    const response = await admin.setProducerMode({ eventKey: 'user_plan.assigned', channelId: 'email', mode: 'unified' })
    expect(response.status).toBe(409)
    await setChannelEnabled('email', true)
    expect((await admin.setProducerMode({ eventKey: 'user_plan.assigned', channelId: 'email', mode: 'unified' })).status).toBe(200)
  })

  it('routes the unified expiry reminder producer and dedupes per expiry', async () => {
    await setChannelEnabled('email', true)
    expect((await asMember.setPreference({ eventId: 'subscription.expiring', channelId: 'email', mode: 'opt_in' })).status).toBe(200)
    await admin.setProducerMode({ eventKey: 'subscription.expiring', channelId: 'email', mode: 'unified' })
    await env.DB.prepare(`INSERT INTO plan_definitions (id, name, description, enabled, version, created_at, updated_at)
      VALUES ('plan-1', '统一', '', 1, 1, ?, ?)`).bind(NOW, NOW).run()
    await env.DB.prepare(`INSERT INTO user_plans (id, user_id, plan_id, starts_at, expires_at, status, source, created_at, updated_at, version)
      VALUES ('inst-1', ?, 'plan-1', ?, ?, 'active', 'admin', ?, ?, 1)`)
      .bind(memberId, Date.now(), Date.now() + 3 * 86_400_000, NOW, NOW).run()
    let senderCalls = 0
    const sender = () => { senderCalls += 1; return Promise.resolve({ ok: true, provider: null as never }) }
    const first = await expiryReminders(env, sender as never)
    expect(first.sent).toBe(1)
    expect(senderCalls).toBe(0)
    const deliveries = await env.DB.prepare(`SELECT d.status FROM notification_deliveries d
      JOIN notifications n ON n.id=d.notification_id JOIN notification_events e ON e.id=n.event_id
      WHERE e.event_key='subscription.expiring'`).all()
    // Email plus always-on in-app.
    expect(deliveries.results).toHaveLength(2)
    // Same expiry: the reminder dedupe row suppresses a second emit.
    const second = await expiryReminders(env, sender as never)
    expect(second.sent).toBe(0)
    expect(second.skipped).toBe(1)
  })

  it('keeps legacy expiry reminders working and recording shadow decisions', async () => {
    await setUserMailSettings(true, ['user_plan.assigned'])
    await setChannelEnabled('email', true)
    await env.DB.prepare(`INSERT INTO plan_definitions (id, name, description, enabled, version, created_at, updated_at)
      VALUES ('plan-1', '统一', '', 1, 1, ?, ?)`).bind(NOW, NOW).run()
    await env.DB.prepare(`INSERT INTO user_plans (id, user_id, plan_id, starts_at, expires_at, status, source, created_at, updated_at, version)
      VALUES ('inst-1', ?, 'plan-1', ?, ?, 'active', 'admin', ?, ?, 1)`)
      .bind(memberId, Date.now(), Date.now() + 3 * 86_400_000, NOW, NOW).run()
    let senderCalls = 0
    const sender = () => { senderCalls += 1; return Promise.resolve({ ok: true, provider: null as never }) }
    const result = await expiryReminders(env, sender as never)
    expect(result.sent).toBe(1)
    expect(senderCalls).toBe(1)
    const shadow = await env.DB.prepare(`SELECT legacy_decision, unified_decision, unified_reason FROM notification_shadow_decisions
      WHERE event_key='subscription.expiring'`).first<{ legacy_decision: string; unified_decision: string; unified_reason: string }>()
    // Legacy keeps its subscribed-by-default semantics; the unified side is
    // off until the user opts in, so the pair is a reviewable mismatch.
    expect(shadow).toEqual({ legacy_decision: 'send', unified_decision: 'skip', unified_reason: 'not_opted_in' })
  })
})

describe('unified notification center P2 inbox and preferences', () => {
  it.each([
    { priority: 'optional', mode: 'opt_out' },
    { priority: 'disabled', mode: 'disabled' },
  ])('delivers to the inbox with channel off, legacy $priority policy and opt-out', async ({ priority, mode }) => {
    await setChannelEnabled('inapp', false)
    const saved = await env.DB.prepare(`UPDATE notification_policies SET mode=?, priority=?
      WHERE event_id='user_plan.assigned' AND channel_id='inapp'`).bind(mode, priority).run()
    expect(saved.meta.changes).toBe(1)
    await env.DB.prepare(`INSERT INTO notification_preferences (user_id, event_id, channel_id, mode, updated_at)
      VALUES (?, 'user_plan.assigned', 'inapp', 'opt_out', ?)`).bind(memberId, NOW).run()

    const emitted = await emitNotification(env, {
      eventKey: 'user_plan.assigned', idempotencyKey: 'inbox-legacy',
      payload: { userId: memberId, planName: '套餐甲' },
      recipients: [{ type: 'user', userId: memberId }],
    })
    expect(emitted.deliveryIds).toHaveLength(1)
    expect(await processNotificationDeliveries(env)).toMatchObject({ sent: 1 })
    expect(await env.DB.prepare('SELECT channel_id, status FROM notification_deliveries WHERE id=?')
      .bind(emitted.deliveryIds[0]).first()).toEqual({ channel_id: 'inapp', status: 'sent' })
    const inbox = await (await asMember.inbox()).json<{ items: Array<{ event_key: string }>; unreadCount: number; total: number }>()
    expect(inbox.total).toBe(1)
    expect(inbox.unreadCount).toBe(1)
    expect(inbox.items).toMatchObject([{ event_key: 'user_plan.assigned' }])
  })

  it('migrates the legacy preference endpoint onto notification_preferences', async () => {
    await setUserMailSettings(true, ['user_plan.assigned', 'user_plan.redeemed'])
    const saved = await (await asMember.saveMailOptOut(['user_plan.assigned'])).json<{ items: Array<{ key: string; subscribed: boolean }> }>()
    expect(saved.items).toEqual([
      { key: 'user_plan.assigned', label: '发放套餐', subscribed: false },
      { key: 'user_plan.redeemed', label: '兑换套餐', subscribed: true },
    ])
    const row = await env.DB.prepare(`SELECT mode FROM notification_preferences
      WHERE user_id=? AND event_id='user_plan.assigned' AND channel_id='email'`).bind(memberId).first<{ mode: string }>()
    expect(row?.mode).toBe('opt_out')
    // The legacy sender honours the migrated source at send time: the enqueue
    // prefilter still queues the row, the delivery re-check skips it.
    await setUserMailSettings(true, ['user_plan.assigned'])
    expect(await enqueueUserMail(env.DB, crypto.randomUUID(), Date.now(), activityEvent('user_plan.assigned', memberId, '套餐甲') as never)).toBe(true)
    await deliverUserMail(env.DB)
    expect(await env.DB.prepare(`SELECT status FROM user_mail_outbox ORDER BY id`).first<{ status: string }>()).toMatchObject({ status: 'skipped' })
    expect(resendCalls).toHaveLength(0)
    // Subscribing again removes the row (no row = subscribed) and delivery sends.
    await saveUserMailOptOut(env.DB, memberId, [])
    const rowAfter = await env.DB.prepare(`SELECT count(*) AS n FROM notification_preferences WHERE user_id=?`).bind(memberId).first<number>('n')
    expect(rowAfter).toBe(0)
    expect(await enqueueUserMail(env.DB, crypto.randomUUID(), Date.now(), activityEvent('user_plan.assigned', memberId, '套餐甲') as never)).toBe(true)
    await deliverUserMail(env.DB)
    expect(resendCalls).toEqual([{ to: 'member@example.com', subject: '已发放套餐：套餐甲' }])
  })

  it('exposes channel bindings and the locale preference for the caller', async () => {
    const bindings = await (await asMember.bindings()).json<{ items: Array<{ channelId: string; bound: boolean; address: string | null }> }>()
    expect(bindings.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ channelId: 'inapp', bound: true }),
      expect.objectContaining({ channelId: 'email', bound: true, address: 'member@example.com' }),
    ]))
    const locale = await (await asMember.locale()).json<{ locale: string }>()
    expect(locale.locale).toBe('zh-CN')
    expect((await asMember.setLocale({ locale: 'en-US' })).status).toBe(200)
    expect(await (await asMember.locale()).json<{ locale: string; options: string[] }>()).toEqual({ locale: 'en-US', options: ['zh-CN', 'en-US'] })
    // The stored locale pins template resolution for the recipient.
    await emitNotification(env, {
      eventKey: 'user_plan.assigned', idempotencyKey: 'locale-1',
      payload: { userId: memberId, planName: 'Plan A' },
      recipients: [{ type: 'user', userId: memberId }],
    })
    const delivery = await env.DB.prepare('SELECT locale FROM notification_deliveries WHERE channel_id=?').bind('inapp').first<{ locale: string }>()
    expect(delivery?.locale).toBe('en-US')
    // Preferences expose the external channels.
    const prefs = await (await asMember.preferences()).json<{ items: Array<{ eventId: string; channelId: string }> }>()
    expect(prefs.items.map(item => item.channelId)).not.toContain('inapp')
    expect(prefs.items).toContainEqual(expect.objectContaining({ eventId: 'user_plan.assigned', channelId: 'email' }))
  })
})

describe('notification center P2 data migration', () => {
  it('migrates legacy preferences, archives terminal outbox rows and imports mail templates', async () => {
    // Rebuild the database in two phases: everything before 0062, legacy data,
    // then 0062 — exactly how production migrates.
    await emptyDatabase(env.DB)
    const pre = migrationEntries.filter(entry => entry.name < '0062_notification_center_p2.sql')
    const p2 = migrationEntries.filter(entry => entry.name === '0062_notification_center_p2.sql')
    await applyD1Migrations(env.DB, pre)
    await setupAdmin()
    memberId = await createMember('member@example.com')
    await env.DB.prepare(`INSERT INTO user_mail_preferences (user_id, opt_out_json, updated_at) VALUES (?, ?, ?)`)
      .bind(memberId, JSON.stringify(['user_plan.revoked', 'user_plan.expiring']), NOW).run()
    await env.DB.prepare(`INSERT INTO user_mail_outbox (user_id, item, dedupe_key, payload, status, attempts, created_at, expires_at, next_attempt_at, delivered_at)
      VALUES (?, 'user_plan.assigned', 'seed-1', ?, 'sent', 1, 1000, 2000, 1000, 1200),
             (?, 'user_plan.redeemed', 'seed-2', ?, 'pending', 0, 1000, 2000, 1000, NULL)`)
      .bind(memberId, JSON.stringify({ planName: '套餐甲', expiresAt: null }), memberId, JSON.stringify({ planName: '套餐乙', expiresAt: null })).run()
    await env.DB.prepare(`INSERT INTO mail_templates (key, subject, body, updated_at) VALUES ('verification', ?, ?, ?)`)
      .bind('我的站 验证码', '{{username}} 你的 {{site_name}} 验证码 {{code}}', NOW).run()
    await applyD1Migrations(env.DB, p2)
    // Preferences migrated as opt-out rows; pending legacy rows untouched.
    const prefs = await env.DB.prepare(`SELECT event_id FROM notification_preferences
      WHERE user_id=? AND channel_id='email' ORDER BY event_id`).bind(memberId).all<{ event_id: string }>()
    expect(prefs.results.map(row => row.event_id)).toEqual(['user_plan.expiring', 'user_plan.revoked'])
    // Terminal outbox row archived into the unified delivery log; pending row left alone.
    const archived = await env.DB.prepare(`SELECT d.status, e.event_key FROM notification_deliveries d
      JOIN notifications n ON n.id=d.notification_id JOIN notification_events e ON e.id=n.event_id
      WHERE e.idempotency_key='legacy-user-mail:1'`).first<{ status: string; event_key: string }>()
    expect(archived).toMatchObject({ status: 'sent', event_key: 'user_plan.assigned' })
    expect(await env.DB.prepare(`SELECT count(*) AS n FROM notification_deliveries d
      JOIN notification_events e ON e.id=d.notification_id WHERE e.idempotency_key='legacy-user-mail:2'`)
      .first<number>('n')).toBe(0)
    // Customized mail template imported as a new version, variables normalised.
    const imported = await env.DB.prepare(`SELECT subject, body FROM notification_templates
      WHERE event_id='account.verification' AND channel_id='email' AND updated_by='legacy-mail-template-migration'`)
      .first<{ subject: string; body: string }>()
    expect(imported).toEqual({
      subject: '我的站 验证码',
      body: '{{username}} 你的 {{siteName}} 验证码 {{code}}',
    })
    // Re-applying 0062 changes nothing (idempotent).
    await applyD1Migrations(env.DB, p2)
    const counts = await env.DB.prepare(`SELECT
      (SELECT count(*) FROM notification_preferences) AS prefs,
      (SELECT count(*) FROM notification_deliveries d
        JOIN notifications n ON n.id=d.notification_id
        JOIN notification_events e ON e.id=n.event_id
        WHERE e.idempotency_key LIKE 'legacy-user-mail:%') AS archived,
      (SELECT count(*) FROM notification_templates WHERE updated_by='legacy-mail-template-migration') AS imported`).first<{
      prefs: number; archived: number; imported: number
    }>()
    expect(counts).toEqual({ prefs: 2, archived: 1, imported: 2 })
  })

  it('migrates the four-mode policy matrix onto three priorities, idempotently and reversibly (0064)', async () => {
    await emptyDatabase(env.DB)
    const pre = migrationEntries.filter(entry => entry.name < '0064_notification_policy_priority.sql')
    const priorityMig = migrationEntries.filter(entry => entry.name === '0064_notification_policy_priority.sql')
    await applyD1Migrations(env.DB, pre)
    // Cover every mapping branch on top of the seeded opt_out rows.
    await env.DB.prepare(`UPDATE notification_policies SET mode='opt_in' WHERE event_id='user_plan.revoked' AND channel_id='inapp'`).run()
    await env.DB.prepare(`UPDATE notification_policies SET mode='required' WHERE event_id='plan.created' AND channel_id='inapp'`).run()
    await env.DB.prepare(`UPDATE notification_policies SET mode='disabled' WHERE event_id='user.registered' AND channel_id='email'`).run()
    // An explicit user preference row must survive untouched.
    await env.DB.prepare(`INSERT INTO notification_preferences (user_id, event_id, channel_id, mode, updated_at)
      VALUES ('usr_mig', 'user_plan.assigned', 'email', 'opt_out', ?)`).bind(NOW).run()

    await applyD1Migrations(env.DB, priorityMig)
    const priorityOf = async (eventId: string, channelId: string) =>
      (await env.DB.prepare('SELECT mode, priority FROM notification_policies WHERE event_id=? AND channel_id=?')
        .bind(eventId, channelId).first<{ mode: string; priority: string }>())!
    // disabled -> disabled, required -> required, opt_in/opt_out -> optional;
    // the legacy mode column keeps the original value as the rollback backup.
    expect(await priorityOf('user_plan.assigned', 'inapp')).toMatchObject({ mode: 'opt_out', priority: 'optional' })
    expect(await priorityOf('user_plan.revoked', 'inapp')).toMatchObject({ mode: 'opt_in', priority: 'optional' })
    expect(await priorityOf('plan.created', 'inapp')).toMatchObject({ mode: 'required', priority: 'required' })
    expect(await priorityOf('user.registered', 'email')).toMatchObject({ mode: 'disabled', priority: 'disabled' })
    // User preference rows are not modified: 0 rows changed.
    const preference = await env.DB.prepare(`SELECT mode FROM notification_preferences
      WHERE user_id='usr_mig' AND event_id='user_plan.assigned' AND channel_id='email'`).first<{ mode: string }>()
    expect(preference?.mode).toBe('opt_out')

    // A post-migration write mirrors the priority into the legacy column.
    await setAdminPolicy(env.DB, 'user_plan.redeemed', 'inapp', 'required', NOW)
    expect(await priorityOf('user_plan.redeemed', 'inapp')).toMatchObject({ mode: 'required', priority: 'required' })

    // Re-applying 0064 changes nothing (idempotent).
    await applyD1Migrations(env.DB, priorityMig)
    expect(await priorityOf('user_plan.revoked', 'inapp')).toMatchObject({ mode: 'opt_in', priority: 'optional' })
    expect(await priorityOf('user_plan.redeemed', 'inapp')).toMatchObject({ mode: 'required', priority: 'required' })

    // Down: the four-mode column returns as the source of truth with the
    // original values (including the mirrored post-migration write).
    await env.DB.batch(orderedMigrationQueries(policyPriorityDownSql).map(query => env.DB.prepare(query)))
    const modeAfterDown = await env.DB.prepare('SELECT mode FROM notification_policies WHERE event_id=? AND channel_id=?')
      .bind('user_plan.redeemed', 'inapp').first<{ mode: string }>()
    expect(modeAfterDown?.mode).toBe('required')
    const preferenceAfterDown = await env.DB.prepare(`SELECT mode FROM notification_preferences
      WHERE user_id='usr_mig' AND event_id='user_plan.assigned' AND channel_id='email'`).first<{ mode: string }>()
    expect(preferenceAfterDown?.mode).toBe('opt_out')
  })
})
