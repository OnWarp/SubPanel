import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { app } from '../../../worker/app'
import { adminActionRegistry } from '../../../worker/admin/actions/catalog'
import { emitNotification } from '../../../worker/notifications/core/service'
import { tokenDigest } from '../../../worker/mcp/oauth'
import { credentialHash } from '../../../worker/notifications/telegram'
import { persistAccountsSnapshot, setUserEmail } from '../../../worker/accounts/d1-repository'
import { hashPassword } from '../../../worker/accounts/password'
import { readAccounts } from '../../../worker/accounts/repository'
import { writeAccountsSnapshot as writeAccounts } from '../../../worker/migration/accounts'
import { enqueueUserMail } from '../../../worker/notifications/user-mail'
import { emptyDatabase, orderedMigrationQueries } from './d1'
import {
  ADMIN_PASSWORD, ADMIN_USERNAME, jsonRequest, login, resetData, setupAdmin, TEST_ORIGIN,
} from './helpers'
import tools from '../fixtures/admin-tools.json'
import downP4 from '../../../migrations/down/0065_notification_center_p4.down.sql?raw'
import up0066 from '../../../migrations/0066_notification_policy_admin_events_required.sql?raw'
import down0066 from '../../../migrations/down/0066_notification_policy_admin_events_required.down.sql?raw'

// P4: MCP parity for the notification operations, secrets unreadable through
// MCP, the read-only end-to-end connection test, the telegram producer switch
// (shadow comparison, unified switch without double sending, rollback), the
// email shadow comparison on aligned configs, and the 0065 migration.

const NOW = Date.now()
const migrations = import.meta.glob('../../../migrations/*.sql', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>
const migrationEntries = Object.entries(migrations).sort().map(([path, sql]) => ({
  name: path.split('/').at(-1)!, queries: orderedMigrationQueries(sql),
}))

const endpoint = new URL('http://127.0.0.1:49158/mcp')
const access = 'a'.repeat(64)
const LEGACY_SECRET = '4:legacy-p4-fixture'
const BOT_TOKEN_VALUE = '424242:unified-secret-bot-token-value'
const WEBHOOK_SECRET_VALUE = 'unified-webhook-secret-1234567890'
const RESEND_KEY_VALUE = 're_unified_secret_key'
const legacyChat = '-424242'
const boundChat = '424242'

const telegramSends: Array<{ chat_id: string; text: string }> = []
let adminCookie = ''

async function connect(permissions: string[]): Promise<Client> {
  const db = env.DB
  const grant = `p4-${crypto.randomUUID()}`
  const expiry = Date.now() + 300_000
  await db.batch([
    db.prepare(`INSERT INTO system_settings(key,value,updated_at) VALUES ('mcp_enabled','true',?)
      ON CONFLICT(key) DO UPDATE SET value='true', updated_at=excluded.updated_at`).bind(new Date().toISOString()),
    db.prepare(`INSERT INTO mcp_grants (id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
      SELECT ?,id,session_version,'subpanel-sdk-local',?,?,'{"users":"all"}',?,? FROM users WHERE username=?`)
      .bind(grant, endpoint.href, JSON.stringify([...new Set(permissions)]), expiry, Date.now(), ADMIN_USERNAME),
    db.prepare('INSERT INTO mcp_tokens(digest,grant_id,kind,expires_at) VALUES (?,?,?,?)')
      .bind(await tokenDigest(access), grant, 'access', expiry),
  ])
  const client = new Client({ name: 'p4-worker-test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(endpoint, {
    fetch: (input, init) => exports.default.fetch(new Request(input, init)),
    requestInit: { headers: { authorization: `Bearer ${access}` } },
  }))
  return client
}

async function listAllTools(client: Client) {
  const listed = []
  let cursor: string | undefined
  do {
    const page = await client.listTools(cursor === undefined ? undefined : { cursor })
    listed.push(...page.tools)
    cursor = page.nextCursor
  } while (cursor !== undefined)
  return listed
}

async function call(path: string, init: RequestInit = {}, cookie = adminCookie) {
  const headers = new Headers(init.headers)
  if (cookie) headers.set('cookie', cookie)
  const tasks: Promise<unknown>[] = []
  const response = await app.fetch(new Request(new URL(path, TEST_ORIGIN), { ...init, headers }), env,
    { waitUntil: (task: Promise<unknown>) => tasks.push(task) } as unknown as ExecutionContext)
  await Promise.all(tasks)
  return response
}
const get = (path: string, cookie?: string) => call(path, { method: 'GET' }, cookie)
const send = (path: string, body: unknown, method = 'POST', cookie?: string) =>
  call(path, jsonRequest(body, { method }), cookie)

/** The legacy 0045 Telegram chain: one connection, one verified target, one immediate rule. */
async function seedLegacyTelegramChain() {
  const db = env.DB
  await db.batch([
    db.prepare(`INSERT INTO notification_connections (id, channel, name, secret_ref, version, verified_at, credential_hash, bot_identity)
      VALUES ('nconn_p4', 'telegram', 'Legacy bot', 'TELEGRAM_BOT_TEST', 1, ?, ?, '4')`)
      .bind(NOW, await credentialHash(LEGACY_SECRET)),
    db.prepare(`INSERT INTO notification_targets (id, connection_id, name, address, enabled, address_version, verified_at, verified_connection_version)
      VALUES ('ntgt_p4', 'nconn_p4', 'Legacy target', ?, 1, 1, ?, 1)`).bind(legacyChat, NOW),
    db.prepare(`INSERT INTO notification_rules (target_id, event_key, outcome, mode, interval_minutes, time_zone, template_version, enabled)
      VALUES ('ntgt_p4', 'plan.created', 'success', 'immediate', 0, 'UTC', 1, 1)`),
    db.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES ('notifications_enabled', 'true', ?)
      ON CONFLICT(key) DO UPDATE SET value='true', updated_at=excluded.updated_at`).bind(new Date().toISOString()),
  ])
}

/** Enable the unified telegram channel and bind the administrator. */
async function enableUnifiedTelegram() {
  const db = env.DB
  await db.batch([
    db.prepare(`UPDATE notification_channels SET enabled=1, updated_at=? WHERE id='telegram'`)
      .bind(new Date().toISOString()),
    db.prepare(`INSERT INTO notification_telegram_bindings (user_id, chat_id, username, first_name, bound_at, updated_at)
      VALUES ('usr_1', ?, 'p4_admin', 'P4', ?, ?)`).bind(boundChat, new Date().toISOString(), new Date().toISOString()),
  ])
}

const setChannel = (id: string, enabled: boolean) =>
  env.DB.prepare('UPDATE notification_channels SET enabled=?, updated_at=? WHERE id=?')
    .bind(enabled ? 1 : 0, new Date().toISOString(), id).run()

const createPlan = () => send('/api/admin/plan-definitions', { name: `P4 plan ${crypto.randomUUID()}`, nodeGroupIds: [], durationSeconds: 3600 }, 'POST')
const setProducerMode = (body: unknown) => send('/api/admin/notifications/producer-modes', body, 'PATCH')

beforeEach(async () => {
  await resetData()
  await emptyDatabase(env.DB)
  await applyD1Migrations(env.DB, migrationEntries)
  // D1 accounts mode (the same readiness flags the e2e harness sets) so the
  // users table backs logins, MCP grants and notification recipients.
  await env.DB.batch(['accounts_d1_ready', 'apps_d1_ready', 'catalog_d1_ready', 'delivery_d1_ready', 'shares_d1_ready']
    .map(flag => env.DB.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES (?, 'true', ?)
      ON CONFLICT(key) DO UPDATE SET value='true', updated_at=excluded.updated_at`).bind(flag, new Date().toISOString())))
  await setupAdmin()
  adminCookie = await login(ADMIN_USERNAME, ADMIN_PASSWORD)
  telegramSends.length = 0
  const mutable = env as unknown as Record<string, unknown>
  mutable.TELEGRAM_BOT_TEST = LEGACY_SECRET
  mutable.TELEGRAM_BOT_TOKEN = BOT_TOKEN_VALUE
  mutable.TELEGRAM_WEBHOOK_SECRET = WEBHOOK_SECRET_VALUE
  mutable.RESEND_API_KEY = RESEND_KEY_VALUE
  mutable.MAIL_FROM = 'noreply@example.com'
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
    const target = String(url)
    if (target.includes('api.telegram.org')) {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      switch (target.split('/').pop()) {
        case 'getMe': return Response.json({ ok: true, result: { id: 4, is_bot: true } })
        case 'getChat': return Response.json({ ok: true, result: { id: Number(body.chat_id) } })
        case 'sendMessage': telegramSends.push(body as { chat_id: string; text: string })
          return Response.json({ ok: true, result: { message_id: 5 } })
        default: throw new Error(`Unexpected telegram method: ${target}`)
      }
    }
    throw new Error(`Unexpected outbound request: ${target}`)
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  const mutable = env as unknown as Record<string, unknown>
  for (const key of ['TELEGRAM_BOT_TEST', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'RESEND_API_KEY', 'MAIL_FROM']) {
    delete mutable[key]
  }
})

describe('P4 MCP parity and secrets', () => {
  it('lists every notification admin action through MCP with identical count, inputs and outputs', async () => {
    const client = await connect(tools.map(tool => tool.permission))
    try {
      const fixtureTools = tools.filter(tool => tool.permission.startsWith('notifications.'))
      const registryIds = [...adminActionRegistry.values()]
        .filter(action => action.permission.startsWith('notifications.')).map(action => action.id).sort()
      // Registry, fixture and MCP agree on the notification operation set.
      expect(registryIds).toEqual(fixtureTools.map(tool => tool.id).sort())
      const listed = await listAllTools(client)
      const byName = new Map(listed.map(tool => [tool.name, tool]))
      const notificationListed = listed.filter(tool => fixtureTools.some(expected => expected.id === tool.name))
      expect(notificationListed).toHaveLength(fixtureTools.length)
      for (const expected of fixtureTools) {
        expect(byName.get(expected.id)).toMatchObject({
          name: expected.id, title: expected.title, description: expected.description,
          inputSchema: expected.inputSchema, outputSchema: expected.outputSchema,
        })
      }
    } finally {
      await client.close()
    }
  })

  it('runs a read-only connection test: list notification operations, read a policy and a delivery record', async () => {
    const db = env.DB
    // One unified delivery so the read-only client can read a real record.
    await setChannel('inapp', true)
    // Priority model (0064): optional combos stay off until the user opts in, and
    // the user-preferences API refuses admin-audience events (404 by design), so
    // set this combo to required in the matrix for the delivery to be recorded.
    expect((await send('/api/admin/notifications/policies', { eventId: 'plan.created', channelId: 'inapp', priority: 'required' }, 'PATCH')).status).toBe(200)
    await emitNotification(env, {
      eventKey: 'plan.created', idempotencyKey: `nc-p4-mcp:${crypto.randomUUID()}`,
      payload: { planId: crypto.randomUUID() }, recipients: [{ type: 'admins' }],
    })
    const client = await connect(['notifications.read', 'mail.settings.read'])
    try {
      const expected = tools.filter(tool => ['notifications.read', 'mail.settings.read'].includes(tool.permission))
      const listed = await listAllTools(client)
      expect(listed.map(tool => tool.name).sort()).toEqual(expected.map(tool => tool.id).sort())
      expect(listed.map(tool => tool.name)).not.toContain('notification_center_policies_update')

      const events = await client.callTool({ name: 'notification_center_events_list', arguments: {} })
      const eventList = events.structuredContent as { events: Array<{ id: string; supportedChannels: string[]; kind: string }> }
      expect(eventList.events.map(event => event.id)).toContain('plan.created')
      expect(eventList.events.find(event => event.id === 'plan.created')!.supportedChannels).toContain('telegram')

      const policies = await client.callTool({ name: 'notification_center_policies_list', arguments: {} })
      const policyList = policies.structuredContent as { policies: Array<{ eventId: string; channelId: string; priority: string }> }
      expect(policyList.policies).toContainEqual(expect.objectContaining({ eventId: 'user_plan.assigned', channelId: 'inapp', priority: 'optional' }))

      const deliveries = await client.callTool({ name: 'notification_center_deliveries_list', arguments: { pageSize: 10 } })
      const deliveryList = deliveries.structuredContent as { items: Array<{ channel_id: string; status: string }>; total: number }
      expect(deliveryList.total).toBeGreaterThanOrEqual(1)
      expect(deliveryList.items[0].channel_id).toBe('inapp')

      // The grant is read-only: a write tool is refused without side effects.
      const refused = await client.callTool({ name: 'notification_center_policies_update',
        arguments: { eventId: 'user_plan.assigned', channelId: 'inapp', priority: 'disabled' } })
      expect(refused).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('FORBIDDEN') }] })
      expect((await db.prepare("SELECT priority FROM notification_policies WHERE event_id='user_plan.assigned' AND channel_id='inapp'").first())?.priority).toBe('optional')
    } finally {
      await client.close()
    }
  })

  it('never exposes channel secrets through MCP', async () => {
    const db = env.DB
    await enableUnifiedTelegram()
    await db.prepare(`UPDATE notification_channels SET config=?, updated_at=? WHERE id='telegram'`)
      .bind(JSON.stringify({ botTokenRef: 'TELEGRAM_BOT_TOKEN', webhookSecretRef: 'TELEGRAM_WEBHOOK_SECRET', botUsername: 'p4_bot' }), new Date().toISOString()).run()
    await db.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES
      ('mail_smtp_url_ref', ?, ?), ('mail_resend_api_key_ref', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`)
      .bind(JSON.stringify('MCP_MAIL_SMTP_URL_P4'), new Date().toISOString(),
        JSON.stringify('MCP_MAIL_RESEND_KEY_P4'), new Date().toISOString()).run()
    const client = await connect(tools.map(tool => tool.permission))
    try {
      const channels = await client.callTool({ name: 'notification_center_channels_list', arguments: {} })
      const payload = JSON.stringify(channels.structuredContent)
      const telegram = (channels.structuredContent as { channels: Array<{ id: string; config: Record<string, unknown>; configured: boolean }> })
        .channels.find(channel => channel.id === 'telegram')!
      expect(telegram.config).toEqual({
        botTokenRef: 'TELEGRAM_BOT_TOKEN', webhookSecretRef: 'TELEGRAM_WEBHOOK_SECRET', botUsername: 'p4_bot',
      })
      expect(telegram.configured).toBe(true)
      expect(payload).not.toContain(BOT_TOKEN_VALUE)
      expect(payload).not.toContain(WEBHOOK_SECRET_VALUE)

      const mail = await client.callTool({ name: 'system_mail_list', arguments: {} })
      const mailText = JSON.stringify(mail.structuredContent)
      expect(mailText).not.toContain(RESEND_KEY_VALUE)
      expect(mailText).not.toContain('password')
      const settings = (mail.structuredContent as { settings: Record<string, unknown> }).settings
      expect(Object.keys(settings).sort()).toEqual(['from', 'provider', 'resendApiKeySet', 'smtpHost', 'smtpPasswordSet', 'smtpPort', 'smtpUser'])
      expect(settings.resendApiKeySet).toBe(true)
      expect(settings.smtpPasswordSet).toBe(true)

      // Templates, producer modes and shadow mismatches carry no secret material either.
      for (const name of ['notification_center_templates_list', 'notification_center_producer_modes_list', 'notification_center_shadow_mismatches_list']) {
        const result = await client.callTool({
          name, arguments: name === 'notification_center_templates_list' ? { eventId: 'plan.created' } : {},
        })
        const text = JSON.stringify(result.structuredContent)
        expect(text).not.toContain(BOT_TOKEN_VALUE)
        expect(text).not.toContain(WEBHOOK_SECRET_VALUE)
        expect(text).not.toContain(RESEND_KEY_VALUE)
      }
    } finally {
      await client.close()
    }
  })
})

describe('P4 telegram producer switch and rollback', () => {
  it('compares shadow decisions, switches to unified without double sending and rolls back', async () => {
    const db = env.DB
    await seedLegacyTelegramChain()
    await enableUnifiedTelegram()
    // Priority model (0064): optional combos stay off until the user opts in, and
    // the user-preferences API refuses admin-audience events (404 by design), so
    // set this combo to required in the matrix for the unified decision to allow.
    expect((await send('/api/admin/notifications/policies', { eventId: 'plan.created', channelId: 'telegram', priority: 'required' }, 'PATCH')).status).toBe(200)

    // Shadow: the legacy chain stays the only real sender; the unified
    // decision is recorded for comparison and matches on aligned configs.
    expect((await createPlan()).status).toBe(201)
    expect((await createPlan()).status).toBe(201)
    let decisions = await db.prepare(`SELECT legacy_decision, legacy_reason, unified_decision, unified_reason, match
      FROM notification_shadow_decisions WHERE event_key='plan.created' AND channel_id='telegram'`).all()
    expect(decisions.results).toHaveLength(2)
    for (const row of decisions.results) {
      expect(row).toMatchObject({ legacy_decision: 'send', legacy_reason: 'ok', unified_decision: 'send', unified_reason: 'allowed', match: 1 })
    }
    expect((await db.prepare("SELECT count(*) AS n FROM notification_outbox WHERE event_key='plan.created'").first())?.n).toBe(2)
    expect((await db.prepare("SELECT count(*) AS n FROM notification_events WHERE event_key='plan.created'").first())?.n).toBe(0)
    expect(telegramSends.map(send => send.chat_id)).toEqual([legacyChat, legacyChat])

    // Switch to unified through the admin action: the occurrence moves to
    // the unified center, the legacy enqueue is skipped — exactly one send.
    const switched = await setProducerMode({ eventKey: 'plan.created', channelId: 'telegram', mode: 'unified' })
    expect(switched.status).toBe(200)
    expect(await switched.json()).toEqual({ eventKey: 'plan.created', channelId: 'telegram', mode: 'unified' })
    expect((await createPlan()).status).toBe(201)
    expect((await db.prepare("SELECT count(*) AS n FROM notification_outbox WHERE event_key='plan.created'").first())?.n).toBe(2)
    expect((await db.prepare("SELECT count(*) AS n FROM notification_events WHERE event_key='plan.created'").first())?.n).toBe(1)
    const deliveries = await db.prepare(`SELECT d.id, d.channel_id, d.status FROM notification_deliveries d
      JOIN notifications n ON n.id=d.notification_id JOIN notification_events e ON e.id=n.event_id
      WHERE e.event_key='plan.created'`).all<{ id: string; channel_id: string; status: string }>()
    expect(deliveries.results.filter(row => row.channel_id === 'telegram')).toHaveLength(1)
    expect(deliveries.results.find(row => row.channel_id === 'telegram')!.status).toBe('sent')
    expect(telegramSends.map(send => send.chat_id)).toEqual([legacyChat, legacyChat, boundChat])

    // Rollback is one mode flip: the legacy chain resumes as the only sender.
    const rolledBack = await setProducerMode({ eventKey: 'plan.created', channelId: 'telegram', mode: 'shadow' })
    expect(rolledBack.status).toBe(200)
    expect((await createPlan()).status).toBe(201)
    expect((await db.prepare("SELECT count(*) AS n FROM notification_outbox WHERE event_key='plan.created'").first())?.n).toBe(3)
    expect((await db.prepare("SELECT count(*) AS n FROM notification_events WHERE event_key='plan.created'").first())?.n).toBe(1)
    expect(telegramSends.map(send => send.chat_id)).toEqual([legacyChat, legacyChat, boundChat, legacyChat])
    decisions = await db.prepare(`SELECT count(*) AS n FROM notification_shadow_decisions
      WHERE event_key='plan.created' AND channel_id='telegram' AND match=1`).all()
    // The rollback occurrence is compared again in shadow mode.
    expect(decisions.results[0].n).toBe(3)
  })

  it('refuses to switch to unified while the telegram channel is disabled', async () => {
    const response = await setProducerMode({ eventKey: 'plan.created', channelId: 'telegram', mode: 'unified' })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'CHANNEL_DISABLED' } })
    const modes = await (await get('/api/admin/notifications/producer-modes')).json<{ modes: Array<{ eventKey: string; channelId: string; mode: string }> }>()
    expect(modes.modes.find(mode => mode.eventKey === 'plan.created' && mode.channelId === 'telegram')!.mode).toBe('shadow')
  })
})

describe('P4 email shadow comparison and mismatch review', () => {
  it('shows no differences on aligned configs and surfaces expected mismatches for review', async () => {
    const db = env.DB
    const accounts = await readAccounts(env)
    const now = new Date().toISOString()
    const member = {
      id: `usr_${accounts.nextUserId}`, username: 'member', role: 'user' as const, enabled: true,
      password: await hashPassword('member password 123'), sessionVersion: 0, deletedAt: null, createdAt: now, updatedAt: now,
    }
    await writeAccounts(env, { ...accounts, users: [...accounts.users, member], nextUserId: accounts.nextUserId + 1 }, now)
    await persistAccountsSnapshot(env.DB, await readAccounts(env))
    await setUserEmail(db, member.id, { email: 'member@example.com', emailNormalized: 'member@example.com', emailVerifiedAt: now }, now)
    await setChannel('email', true)
    await db.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES
      ('user_settings.user_mail_enabled', 'true', ?), ('user_settings.user_mail_items', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`)
      .bind(new Date().toISOString(), JSON.stringify(['user_plan.assigned']), new Date().toISOString()).run()
    // Priority model (0064): optional combos stay off until the user opts in.
    // The member has no login in this test, so seed the opt-in row directly
    // (the user-facing API path is covered by the P2 setPreference tests).
    await db.prepare('INSERT INTO notification_preferences (user_id, event_id, channel_id, mode, updated_at) VALUES (?, ?, ?, ?, ?)').bind(member.id, 'user_plan.assigned', 'email', 'opt_in', now).run()

    // Aligned configs: the legacy three-factor decision and the unified
    // policy matrix agree — zero mismatches (count and sample checks).
    const occurrence = (id: string) => enqueueUserMail(db, id, NOW, {
      type: 'user_plan.assigned', actorType: 'admin', subjectUserId: member.id,
      resourceType: 'user_plan', details: { planName: 'P4 plan', expiresAt: null },
    })
    await occurrence('p4-mail-1')
    let summary = await db.prepare(`SELECT count(*) AS total, sum(match) AS matched,
      sum(CASE WHEN match=0 THEN 1 ELSE 0 END) AS mismatches FROM notification_shadow_decisions
      WHERE event_key='user_plan.assigned' AND channel_id='email'`).first<{ total: number; matched: number; mismatches: number }>()
    expect(summary).toMatchObject({ total: 1, matched: 1, mismatches: 0 })
    const sample = await db.prepare(`SELECT legacy_decision, legacy_reason, unified_decision, unified_reason, match
      FROM notification_shadow_decisions WHERE occurrence_key='legacy:p4-mail-1'`).first()
    expect(sample).toMatchObject({ legacy_decision: 'send', legacy_reason: 'ok', unified_decision: 'send', unified_reason: 'allowed', match: 1 })
    expect((await db.prepare("SELECT count(*) AS n FROM user_mail_outbox WHERE item='user_plan.assigned'").first())?.n).toBe(1)
    expect((await db.prepare("SELECT count(*) AS n FROM notification_events WHERE event_key='user_plan.assigned'").first())?.n).toBe(0)

    // Turning the legacy master switch off creates an expected divergence
    // (legacy skip vs unified allow) that the mismatch review surfaces.
    await db.prepare("UPDATE system_settings SET value='false' WHERE key='user_settings.user_mail_enabled'").run()
    await occurrence('p4-mail-2')
    summary = await db.prepare(`SELECT count(*) AS total, sum(match) AS matched,
      sum(CASE WHEN match=0 THEN 1 ELSE 0 END) AS mismatches FROM notification_shadow_decisions
      WHERE event_key='user_plan.assigned' AND channel_id='email'`).first<{ total: number; matched: number; mismatches: number }>()
    expect(summary).toMatchObject({ total: 2, matched: 1, mismatches: 1 })
    const mismatches = await (await get('/api/admin/notifications/shadow/mismatches')).json<{ mismatches: Array<{ occurrenceKey: string; eventKey: string; legacyDecision: string; unifiedDecision: string }> }>()
    expect(mismatches.mismatches.find(row => row.occurrenceKey === 'legacy:p4-mail-2')).toMatchObject({
      eventKey: 'user_plan.assigned', legacyDecision: 'skip', unifiedDecision: 'send',
    })
    // No double real send in shadow mode either way.
    expect((await db.prepare("SELECT count(*) AS n FROM user_mail_outbox").first())?.n).toBe(1)
  })
})

describe('P4 migration 0065', () => {
  it('seeds the telegram producer modes as shadow and drops the dead digest table', async () => {
    const db = env.DB
    const modes = await db.prepare('SELECT event_key, channel_id, mode FROM notification_producer_modes ORDER BY event_key, channel_id').all()
    expect(modes.results).toEqual([
      { event_key: 'plan.created', channel_id: 'telegram', mode: 'shadow' },
      { event_key: 'subscription.expiring', channel_id: 'email', mode: 'shadow' },
      { event_key: 'user.registered', channel_id: 'telegram', mode: 'shadow' },
      { event_key: 'user_plan.assigned', channel_id: 'email', mode: 'shadow' },
      { event_key: 'user_plan.expiring', channel_id: 'email', mode: 'shadow' },
      { event_key: 'user_plan.redeemed', channel_id: 'email', mode: 'shadow' },
      { event_key: 'user_plan.revoked', channel_id: 'email', mode: 'shadow' },
    ])
    expect(await db.prepare("SELECT name FROM sqlite_schema WHERE name='notification_digest_batches'").first()).toBeNull()

    // The down script recreates the dead table exactly as 0045 defined it and
    // removes only the two seeded rows (still at their seeded value).
    const statements = orderedMigrationQueries(downP4)
    await db.batch(statements.map(statement => db.prepare(statement)))
    expect(await db.prepare("SELECT name FROM sqlite_schema WHERE name='notification_digest_batches'").first())
      .toMatchObject({ name: 'notification_digest_batches' })
    const afterDown = await db.prepare("SELECT count(*) AS n FROM notification_producer_modes WHERE channel_id='telegram'").first<{ n: number }>()
    expect(afterDown.n).toBe(0)
  })
})

describe('P5 finish-up: admin-audience events default priority', () => {
  it('sets plan.created / user.registered to required (Roye 2026-12-08 approved; migration 0066)', async () => {
    // Admin-audience events never appear in any user's preference matrix…
    const list = await get('/api/me/notifications/preferences', adminCookie)
    expect(list.status).toBe(200)
    const items = (await list.json()) as { items: Array<{ eventId: string }> }
    expect(items.items.map(item => item.eventId)).not.toContain('plan.created')
    expect(items.items.map(item => item.eventId)).not.toContain('user.registered')
    // …and writes are refused (404 NOTIFICATION_EVENT_NOT_FOUND).
    for (const eventId of ['plan.created', 'user.registered']) {
      const res = await send('/api/me/notifications/preferences', { eventId, channelId: 'telegram', mode: 'opt_in' }, 'PUT', adminCookie)
      expect(res.status).toBe(404)
    }
    // Migration 0066 (Roye 2026-12-08 approved) sets the six seeded rows
    // (inapp/email/telegram per event) to required, with mode mirroring
    // priority per legacyModeMirror. The other 17 policy rows stay optional.
    const rows = await env.DB.prepare(`SELECT event_id, channel_id, mode, priority FROM notification_policies
      WHERE event_id IN ('plan.created','user.registered') ORDER BY event_id, channel_id`)
      .all<{ event_id: string; channel_id: string; mode: string; priority: string }>()
    expect(rows.results.length).toBe(6)
    expect(rows.results.every(row => row.priority === 'required')).toBe(true)
    expect(rows.results.every(row => row.mode === 'required')).toBe(true)
  })

  it('rolls 0066 back down (optional/opt_out) and re-applies it (required)', async () => {
    const db = env.DB
    // Down reverts only the six rows 0066 touched.
    await db.batch(orderedMigrationQueries(down0066).map(statement => db.prepare(statement)))
    const down = await db.prepare(`SELECT event_id, channel_id, mode, priority FROM notification_policies
      WHERE event_id IN ('plan.created','user.registered') ORDER BY event_id, channel_id`)
      .all<{ event_id: string; channel_id: string; mode: string; priority: string }>()
    expect(down.results.length).toBe(6)
    expect(down.results.every(row => row.priority === 'optional')).toBe(true)
    expect(down.results.every(row => row.mode === 'opt_out')).toBe(true)
    // Re-applying the up migration restores required; a second run is a
    // no-op because the guard only matches optional rows (idempotent).
    await db.batch(orderedMigrationQueries(up0066).map(statement => db.prepare(statement)))
    const up = await db.prepare(`SELECT priority FROM notification_policies
      WHERE event_id IN ('plan.created','user.registered')`).all<{ priority: string }>()
    expect(up.results.length).toBe(6)
    expect(up.results.every(row => row.priority === 'required')).toBe(true)
    await db.batch(orderedMigrationQueries(up0066).map(statement => db.prepare(statement)))
    const upAgain = await db.prepare(`SELECT count(*) AS n FROM notification_policies
      WHERE event_id IN ('plan.created','user.registered') AND priority='required'`).first<{ n: number }>()
    expect(upAgain.n).toBe(6)
  })
})
