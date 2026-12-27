import { applyD1Migrations, env } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../../worker/app'
import { hashPassword } from '../../../worker/accounts/password'
import { readAccounts } from '../../../worker/accounts/repository'
import { writeAccountsSnapshot as writeAccounts } from '../../../worker/migration/accounts'
import { persistAccountsSnapshot, setUserEmail } from '../../../worker/accounts/d1-repository'
import { processNotificationDeliveries } from '../../../worker/notifications/core/delivery'
import { getChannelProvider, listChannelProviders } from '../../../worker/notifications/core/registry'
import { emitNotification } from '../../../worker/notifications/core/service'
import { consumeBindToken, issueBindToken, unbindTelegram, BIND_TOKEN_TTL_MS } from '../../../worker/notifications/telegram-binding'
import { emptyDatabase, orderedMigrationQueries } from './d1'
import { ADMIN_PASSWORD, ADMIN_USERNAME, jsonRequest, login, resetData, setupAdmin, TEST_ORIGIN } from './helpers'

const NOW = '2026-01-01T00:00:00.000Z'
const migrations = import.meta.glob('../../../migrations/*.sql', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>

// P3: Telegram channel — provider registration, bind-token flow, webhook
// (secret check, update_id dedupe, /start binding, explicit conflicts),
// unified outbox delivery with Retry-After / permanent errors, unbind
// cancelling pending deliveries, preference matrix integration and the admin
// webhook-register action. All Bot API traffic is mocked via fetch.

const BOT_TOKEN = '123456789:AAE_test_bot_token'
const WEBHOOK_SECRET = 'test-webhook-secret-0123456789'

type TelegramCall = { method: string; body: Record<string, unknown> }
const telegramCalls: TelegramCall[] = []
let telegramMode: 'ok' | 'ratelimit' | 'forbidden' = 'ok'
let rateLimitAfterSec = 30

async function createMember(username: string, email: string) {
  const accounts = await readAccounts(env)
  const user = {
    id: `usr_${accounts.nextUserId}`, username, role: 'user' as const, enabled: true,
    password: await hashPassword('member password 123'), sessionVersion: 0, deletedAt: null, createdAt: NOW, updatedAt: NOW,
  }
  const next = { ...accounts, users: [...accounts.users, user], nextUserId: accounts.nextUserId + 1 }
  await writeAccounts(env, next, NOW)
  await persistAccountsSnapshot(env.DB, next)
  await setUserEmail(env.DB, user.id, { email, emailNormalized: email, emailVerifiedAt: NOW }, NOW)
  return user.id
}

let memberId = ''
let adminCookie = ''
let memberCookie = ''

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

const webhook = (body: unknown, secret: string | null = WEBHOOK_SECRET, method = 'POST') => {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (secret) headers.set('X-Telegram-Bot-Api-Secret-Token', secret)
  return call('/api/telegram/webhook', { method, headers, body: JSON.stringify(body) }, '')
}
const startUpdate = (updateId: number, chatId: number, token: string | null, type = 'private') => ({
  update_id: updateId,
  message: {
    chat: { id: chatId, type },
    from: { username: `user${chatId}`, first_name: 'TG' },
    text: token ? `/start ${token}` : '/start',
  },
})

const asMember = {
  binding: () => get('/api/me/notifications/telegram/binding', memberCookie),
  bindToken: () => send('/api/me/notifications/telegram/bind-token', {}, 'POST', memberCookie),
  unbind: () => send('/api/me/notifications/telegram/unbind', {}, 'POST', memberCookie),
  preferences: () => get('/api/me/notifications/preferences', memberCookie),
  setPreference: (body: unknown) => send('/api/me/notifications/preferences', body, 'PUT', memberCookie),
  bindings: () => get('/api/me/notifications/bindings', memberCookie),
}
const admin = {
  channels: () => get('/api/admin/notifications/channels'),
  setChannel: (id: string, body: unknown) => send(`/api/admin/notifications/channels/${id}`, body, 'PATCH'),
  setPolicy: (body: unknown) => send('/api/admin/notifications/policies', body, 'PATCH'),
  registerWebhook: () => send('/api/admin/notifications/telegram/webhook', {}),
  deliveries: (query = '') => get(`/api/admin/notifications/deliveries${query}`),
}

const tgDeliveries = async (filter = '') => (await env.DB.prepare(`SELECT d.id, d.status, d.attempts, d.next_attempt_at, d.error
  FROM notification_deliveries d JOIN notifications n ON n.id=d.notification_id
  WHERE d.channel_id='telegram' ${filter} ORDER BY d.id`).all()).results
const setTelegramSecrets = (withSecrets: boolean) => {
  const mutable = env as unknown as Record<string, unknown>
  if (withSecrets) {
    mutable.TELEGRAM_BOT_TOKEN = BOT_TOKEN
    mutable.TELEGRAM_WEBHOOK_SECRET = WEBHOOK_SECRET
  } else {
    delete mutable.TELEGRAM_BOT_TOKEN
    delete mutable.TELEGRAM_WEBHOOK_SECRET
  }
}
const planPayload = { userId: '', planId: crypto.randomUUID(), planName: '测试套餐', expiresAt: Date.now() + 86_400_000 }

beforeEach(async () => {
  await resetData()
  await emptyDatabase(env.DB)
  await applyD1Migrations(env.DB, Object.entries(migrations).sort().map(([path, sql]) => ({
    name: path.split('/').at(-1)!, queries: orderedMigrationQueries(sql),
  })))
  await setupAdmin()
  memberId = await createMember('member', 'member@example.com')
  planPayload.userId = memberId
  adminCookie = await login(ADMIN_USERNAME, ADMIN_PASSWORD)
  memberCookie = await login('member', 'member password 123')
  telegramCalls.length = 0
  telegramMode = 'ok'
  rateLimitAfterSec = 30
  setTelegramSecrets(true)
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
    const parsed = new URL(String(url))
    if (parsed.hostname === 'api.telegram.org') {
      const method = parsed.pathname.split('/').pop()!
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      telegramCalls.push({ method, body })
      if (telegramMode === 'ratelimit') {
        return Response.json({ ok: false, description: 'Too Many Requests', parameters: { retry_after: rateLimitAfterSec } }, { status: 429 })
      }
      if (telegramMode === 'forbidden') {
        return Response.json({ ok: false, description: 'Forbidden: bot was blocked by the user' }, { status: 403 })
      }
      return Response.json({ ok: true, result: { message_id: telegramCalls.length } })
    }
    throw new Error(`Unexpected outbound request: ${String(url)}`)
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  setTelegramSecrets(false)
})

describe('notification center P3: telegram channel', () => {
  it('registers the telegram provider and seeds the channel disabled with secret-reference-only config', async () => {
    expect(listChannelProviders().map(p => p.id).sort()).toEqual(['email', 'inapp', 'telegram'])
    const provider = getChannelProvider('telegram')!
    expect(provider.capabilities).toMatchObject({ text: true, retryAfter: true, test: true })
    const response = await admin.channels()
    const { channels } = await response.json<{ channels: Array<{ id: string; enabled: boolean; config: Record<string, unknown> }> }>()
    expect(channels.map(channel => channel.id).sort()).toEqual(['email', 'telegram'])
    const telegram = channels.find(c => c.id === 'telegram')!
    expect(telegram.enabled).toBe(false)
    // Config holds reference names only; the secret values never appear.
    expect(telegram.config.botTokenRef).toBe('TELEGRAM_BOT_TOKEN')
    expect(JSON.stringify(channels)).not.toContain(BOT_TOKEN)
    expect(JSON.stringify(channels)).not.toContain(WEBHOOK_SECRET)
  })

  it('validates config by format only (no real Bot API call) and refuses malformed refs', async () => {
    // Missing secrets -> problems reported, and saving a new config is refused
    // until the Worker secrets exist (still no outbound call).
    setTelegramSecrets(false)
    const missing = await admin.setChannel('telegram', { config: { botTokenRef: 'TELEGRAM_BOT_TOKEN', webhookSecretRef: 'TELEGRAM_WEBHOOK_SECRET' } })
    expect(missing.status).toBe(422)
    expect(telegramCalls).toHaveLength(0)
    // Malformed reference is a format error.
    setTelegramSecrets(true)
    const badRef = await admin.setChannel('telegram', { config: { botTokenRef: 'not a ref!', webhookSecretRef: 'TELEGRAM_WEBHOOK_SECRET' } })
    expect(badRef.status).toBe(422)
    const badName = await admin.setChannel('telegram', { config: { botTokenRef: 'TELEGRAM_BOT_TOKEN', webhookSecretRef: 'TELEGRAM_WEBHOOK_SECRET', botUsername: 'x' } })
    expect(badName.status).toBe(422)
    // Well-formed refs + secrets present -> accepted, still no outbound call.
    const ok = await admin.setChannel('telegram', { config: { botTokenRef: 'TELEGRAM_BOT_TOKEN', webhookSecretRef: 'TELEGRAM_WEBHOOK_SECRET', botUsername: 'site_bot' } })
    expect(ok.status).toBe(200)
    expect(telegramCalls).toHaveLength(0)
    const listed = await (await admin.channels()).json<{ channels: Array<{ id: string; config: Record<string, unknown>; configProblems: string[] }> }>()
    const telegram = listed.channels.find(c => c.id === 'telegram')!
    expect(telegram.configProblems).toEqual([])
    expect(telegram.config.botUsername).toBe('site_bot')
    expect(JSON.stringify(listed)).not.toContain(BOT_TOKEN)
  })

  it('reports missing Bot secrets and refuses to issue a binding token', async () => {
    setTelegramSecrets(false)
    const status = await asMember.binding()
    expect(status.status).toBe(200)
    expect(await status.json()).toEqual({
      configured: false, bound: false, chatId: null, username: null, boundAt: null,
    })
    const response = await asMember.bindToken()
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      error: { code: 'TELEGRAM_BOT_NOT_CONFIGURED', message: '未配置 Telegram Bot' },
    })
    expect(await env.DB.prepare('SELECT count(*) FROM notification_telegram_bind_tokens').first('count(*)')).toBe(0)
  })

  it('issues short-lived one-time unguessable bind tokens and consumes them atomically', async () => {
    const first = await issueBindToken(env.DB, memberId, 1_000)
    expect(first.expiresAt).toBe(1_000 + BIND_TOKEN_TTL_MS)
    expect(first.token).toMatch(/^[0-9a-f]{64}$/u)
    const second = await issueBindToken(env.DB, memberId, 2_000)
    expect(second.token).not.toBe(first.token)
    // Issuing a new token invalidates the previous one.
    expect((await consumeBindToken(env.DB, first.token, 3_000)).ok).toBe(false)
    // Atomic consumption: exactly one winner.
    const winner = await consumeBindToken(env.DB, second.token, 3_000)
    expect(winner).toEqual({ ok: true, userId: memberId })
    expect((await consumeBindToken(env.DB, second.token, 3_001))).toEqual({ ok: false, reason: 'used' })
    // Expired tokens are rejected.
    const third = await issueBindToken(env.DB, memberId, 4_000)
    expect((await consumeBindToken(env.DB, third.token, 4_000 + BIND_TOKEN_TTL_MS + 1))).toEqual({ ok: false, reason: 'expired' })
    // Garbage tokens never match.
    expect((await consumeBindToken(env.DB, 'zzzz', 5_000)).ok).toBe(false)
    // API surface: token returned once, deep link uses the configured bot username.
    await admin.setChannel('telegram', { config: { botTokenRef: 'TELEGRAM_BOT_TOKEN', webhookSecretRef: 'TELEGRAM_WEBHOOK_SECRET', botUsername: 'site_bot' } })
    const response = await asMember.bindToken()
    expect(response.status).toBe(200)
    const body = await response.json<{ token: string; expiresAt: number; url: string }>()
    expect(body.token).toMatch(/^[0-9a-f]{64}$/u)
    expect(body.url).toBe(`https://t.me/site_bot?start=${body.token}`)
    expect((await asMember.bindToken()).status).toBe(200)
  })

  it('webhook checks the secret, dedupes by update_id and binds via /start with explicit conflicts', async () => {
    // No channel row secret resolution without configured refs -> still 404/401 safe.
    expect((await webhook(startUpdate(1, 1001, 'x'), 'wrong-secret')).status).toBe(401)
    expect((await webhook(startUpdate(2, 1001, 'x'), null)).status).toBe(401)

    const issue = await (await asMember.bindToken()).json<{ token: string }>()
    // Non-private chats and non-/start messages are acknowledged but ignored.
    expect((await webhook(startUpdate(10, 1001, issue.token, 'group'))).status).toBe(200)
    expect((await webhook({ update_id: 11, message: { chat: { id: 1001, type: 'private' }, text: 'hello' } })).status).toBe(200)
    expect(await env.DB.prepare('SELECT count(*) AS n FROM notification_telegram_bindings').first<{ n: number }>('n')).toBe(0)

    // /start with the token binds the chat.
    const bound = await webhook(startUpdate(12, 1001, issue.token))
    expect(bound.status).toBe(200)
    expect(await bound.json()).toMatchObject({ ok: true, bound: true })
    const binding = await (await asMember.binding()).json<{ bound: boolean; chatId: string; username: string }>()
    expect(binding).toMatchObject({ configured: true, bound: true, chatId: '1001', username: 'user1001' })
    // The confirmation reply went through the mocked Bot API (token never logged).
    expect(telegramCalls.some(c => c.method === 'sendMessage' && c.body.chat_id === '1001')).toBe(true)

    // Replay of the same update_id is deduped; token replay is rejected as used.
    const replay = await webhook(startUpdate(12, 1001, issue.token))
    expect(await replay.json()).toMatchObject({ ok: true, duplicate: true })
    const reused = await webhook(startUpdate(13, 1002, issue.token))
    expect(await reused.json()).toMatchObject({ ok: true, bound: false, reason: 'used' })

    // Conflict: another account cannot steal the same Telegram identity.
    const secondMember = await createMember('member2', 'member2@example.com')
    const secondToken = await issueBindToken(env.DB, secondMember, Date.now())
    const conflict = await webhook(startUpdate(14, 1001, secondToken.token))
    expect(await conflict.json()).toMatchObject({ ok: true, bound: false, reason: 'chat_bound_to_other' })
    // Conflict: the same account cannot bind a second Telegram identity.
    const rebind = await webhook(startUpdate(15, 2002, issue.token === secondToken.token ? 'x' : (await issueBindToken(env.DB, memberId, Date.now())).token))
    expect(await rebind.json()).toMatchObject({ ok: true, bound: false, reason: 'user_bound_to_other' })
    // Expired token via webhook.
    const stale = await issueBindToken(env.DB, secondMember, Date.now() - BIND_TOKEN_TTL_MS - 1)
    const expired = await webhook(startUpdate(16, 3003, stale.token))
    expect(await expired.json()).toMatchObject({ ok: true, bound: false, reason: 'expired' })
  })

  it('delivers telegram notifications through the unified outbox with Retry-After and permanent-failure handling', async () => {
    await admin.setChannel('telegram', { enabled: true, config: { botTokenRef: 'TELEGRAM_BOT_TOKEN', webhookSecretRef: 'TELEGRAM_WEBHOOK_SECRET' } })
    const issue = await (await asMember.bindToken()).json<{ token: string }>()
    await webhook(startUpdate(20, 4242, issue.token))

    // Optional combinations deliver only once the user opts in (default off).
    expect((await asMember.setPreference({ eventId: 'user_plan.assigned', channelId: 'telegram', mode: 'opt_in' })).status).toBe(200)
    expect((await asMember.setPreference({ eventId: 'user_plan.redeemed', channelId: 'telegram', mode: 'opt_in' })).status).toBe(200)

    // Emit fans out a telegram delivery for the bound user.
    const emitted = await emitNotification(env, {
      eventKey: 'user_plan.assigned', idempotencyKey: 'tg-1', payload: planPayload,
      recipients: [{ type: 'user', userId: memberId }],
    })
    const tg = await tgDeliveries()
    expect(emitted.deliveryIds).toContain(tg[0].id)
    expect(tg[0].status).toBe('queued')

    // Successful send.
    const now = Date.now()
    const summary = await processNotificationDeliveries(env, { now, baseBackoffMs: 1000 })
    expect(summary.sent).toBe(2)
    const sent = (await tgDeliveries())[0]
    expect(sent.status).toBe('sent')
    const texts = telegramCalls.filter(c => c.method === 'sendMessage' && c.body.chat_id === '4242').map(c => String(c.body.text))
    expect(texts.some(text => text.includes('测试套餐'))).toBe(true)

    // 429 honors Retry-After over the backoff schedule.
    telegramMode = 'ratelimit'
    rateLimitAfterSec = 120
    await emitNotification(env, { eventKey: 'user_plan.redeemed', idempotencyKey: 'tg-2', payload: planPayload, recipients: [{ type: 'user', userId: memberId }] })
    const now2 = Date.now()
    const limited = await processNotificationDeliveries(env, { now: now2, baseBackoffMs: 1000, maxBackoffMs: 5000 })
    expect(limited.retry).toBe(1)
    const waiting = (await tgDeliveries(`AND d.status='retry_wait'`))[0]
    expect(waiting.next_attempt_at).toBe(now2 + 120_000)
    const attempts = await env.DB.prepare('SELECT outcome, error FROM notification_delivery_attempts WHERE delivery_id=? ORDER BY id')
      .bind(waiting.id).all<{ outcome: string; error: string | null }>()
    expect(attempts.results.at(-1)).toMatchObject({ outcome: 'retry' })

    // Permanent error (blocked) -> failed, no automatic retry.
    telegramMode = 'forbidden'
    const failed = await processNotificationDeliveries(env, { now: waiting.next_attempt_at, baseBackoffMs: 1 })
    expect(failed.failed).toBe(1)
    expect((await tgDeliveries(`AND d.status='failed'`)).length).toBe(1)
    // Admin-visible delivery log exposes the telegram rows.
    const list = await (await admin.deliveries('?channelId=telegram')).json<{ total: number; items: Array<{ channel_id: string; status: string }> }>()
    expect(list.total).toBe(2)
    expect(list.items.every(i => i.channel_id === 'telegram')).toBe(true)
  })

  it('skips telegram delivery when the user has no binding and cancels pending ones on unbind', async () => {
    await admin.setChannel('telegram', { enabled: true, config: { botTokenRef: 'TELEGRAM_BOT_TOKEN', webhookSecretRef: 'TELEGRAM_WEBHOOK_SECRET' } })
    // Unbound user: no telegram delivery is created.
    const emitted = await emitNotification(env, {
      eventKey: 'user_plan.assigned', idempotencyKey: 'tg-nobind', payload: planPayload,
      recipients: [{ type: 'user', userId: memberId }],
    })
    expect(await tgDeliveries()).toHaveLength(0)
    expect(emitted.deliveryIds).toHaveLength(1)
    expect(await env.DB.prepare('SELECT channel_id FROM notification_deliveries WHERE id=?')
      .bind(emitted.deliveryIds[0]).first('channel_id')).toBe('inapp')

    // Bind, emit (queued), then unbind -> pending cancelled.
    const issue = await (await asMember.bindToken()).json<{ token: string }>()
    await webhook(startUpdate(30, 5555, issue.token))
    // Optional combinations deliver only once the user opts in (default off).
    expect((await asMember.setPreference({ eventId: 'user_plan.assigned', channelId: 'telegram', mode: 'opt_in' })).status).toBe(200)
    await emitNotification(env, { eventKey: 'user_plan.assigned', idempotencyKey: 'tg-unbind', payload: planPayload, recipients: [{ type: 'user', userId: memberId }] })
    expect((await tgDeliveries(`AND d.status='queued'`)).length).toBe(1)
    const unbindResponse = await asMember.unbind()
    expect(unbindResponse.status).toBe(200)
    expect(await unbindResponse.json()).toMatchObject({ ok: true, cancelled: 1 })
    expect((await tgDeliveries(`AND d.status='cancelled'`)).length).toBe(1)
    // After unbind the user has no address again: new emits skip telegram.
    await emitNotification(env, { eventKey: 'user_plan.redeemed', idempotencyKey: 'tg-after-unbind', payload: planPayload, recipients: [{ type: 'user', userId: memberId }] })
    expect(await tgDeliveries()).toHaveLength(1)
    // Outstanding bind tokens were invalidated too.
    await expect((await webhook(startUpdate(31, 6666, issue.token))).json()).resolves.toMatchObject({ ok: true, bound: false, reason: 'used' })
    // Direct unbind helper is idempotent.
    expect(await unbindTelegram(env.DB, memberId)).toBe(0)
  })

  it('exposes telegram in the user preference matrix and enforces admin-disabled combos', async () => {
    const prefs = await (await asMember.preferences()).json<{ items: Array<{ eventId: string; channelId: string; canEdit: boolean; effective: string }> }>()
    const tg = prefs.items.filter(i => i.channelId === 'telegram')
    expect(tg.length).toBeGreaterThan(0)
    // Optional combinations default off: no preference row means off until the user opts in.
    expect(tg.every(i => i.canEdit && i.effective === 'off')).toBe(true)
    expect(tg.map(i => i.eventId)).toContain('user_plan.assigned')
    // User can opt out of a telegram combo.
    expect((await asMember.setPreference({ eventId: 'user_plan.assigned', channelId: 'telegram', mode: 'opt_out' })).status).toBe(200)
    // Admin disabled: hidden from the matrix and the write path refuses.
    expect((await admin.setPolicy({ eventId: 'user_plan.assigned', channelId: 'telegram', priority: 'disabled' })).status).toBe(200)
    const after = await (await asMember.preferences()).json<{ items: Array<{ eventId: string; channelId: string }> }>()
    expect(after.items.find(i => i.eventId === 'user_plan.assigned' && i.channelId === 'telegram')).toBeUndefined()
    expect((await asMember.setPreference({ eventId: 'user_plan.assigned', channelId: 'telegram', mode: 'opt_in' })).status).toBe(409)
    // Bindings list reports the telegram binding status through the provider.
    const issue = await (await asMember.bindToken()).json<{ token: string }>()
    await webhook(startUpdate(40, 7777, issue.token))
    const bindings = await (await asMember.bindings()).json<{ items: Array<{ channelId: string; bound: boolean; address: string | null }> }>()
    const tgBinding = bindings.items.find(b => b.channelId === 'telegram')!
    expect(tgBinding).toMatchObject({ bound: true, address: '7777' })
  })

  it('registers the webhook via setWebhook only when secrets are configured, without leaking them', async () => {
    // F03: without a server-verified panel domain the register refuses and
    // never emits an outbound call. Migration 0007 seeds one, so clear it.
    await env.DB.batch([
      env.DB.prepare('DELETE FROM domain_bindings'),
      env.DB.prepare('DELETE FROM domains'),
      env.DB.prepare(`UPDATE site_settings SET primary_domain_id = NULL WHERE id = 'default'`),
    ])
    setTelegramSecrets(true)
    const noDomain = await admin.registerWebhook()
    expect(noDomain.status).toBe(409)
    expect((await noDomain.json() as { error: { code: string } }).error.code).toBe('PANEL_DOMAIN_UNVERIFIED')
    expect(telegramCalls).toHaveLength(0)

    // Seed a verified, enabled primary panel domain: the callback URL is
    // generated server-side as a fixed HTTPS path on that domain. N09: the
    // webhook requires a *fresh* verification, so verified_at must be recent.
    const freshNow = new Date().toISOString()
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO domains (id, hostname, verification_status, verified_at, last_checked_at, created_at, updated_at)
        VALUES ('dom_test', 'subpanel.test', 'verified', ?, ?, ?, ?)`).bind(freshNow, freshNow, freshNow, freshNow),
      env.DB.prepare(`INSERT INTO domain_bindings (id, domain_id, purpose, enabled, is_primary, created_at, updated_at)
        VALUES ('dom_panel_test', 'dom_test', 'panel', 1, 1, ?, ?)`).bind(NOW, NOW),
    ])

    // Secrets missing -> 409, no outbound call.
    setTelegramSecrets(false)
    const refused = await admin.registerWebhook()
    expect(refused.status).toBe(409)
    expect(telegramCalls).toHaveLength(0)

    setTelegramSecrets(true)
    const ok = await admin.registerWebhook()
    expect(ok.status).toBe(200)
    expect(await ok.json()).toMatchObject({ ok: true, webhookUrl: 'https://subpanel.test/api/telegram/webhook', detail: null })
    const setWebhook = telegramCalls.find(c => c.method === 'setWebhook')!
    expect(String(setWebhook.body.url)).toBe('https://subpanel.test/api/telegram/webhook')
    expect(setWebhook.body.secret_token).toBe(WEBHOOK_SECRET)
    expect(JSON.stringify(telegramCalls)).toContain(WEBHOOK_SECRET) // only inside the outbound API call, never stored
    expect(await env.DB.prepare(`SELECT config FROM notification_channels WHERE id='telegram'`).first<{ config: string }>('config'))
      .not.toContain(WEBHOOK_SECRET)
    // Non-admin cannot call it.
    expect((await send('/api/admin/notifications/telegram/webhook', {}, 'POST', memberCookie)).status).toBe(403)
  })
})
