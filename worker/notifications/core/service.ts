import './events.js'
import './providers.js'
import { getChannelProvider, getNotificationEvent, type NotificationEventDefinition } from './registry.js'
import { resolvePolicy, readChannel } from './policy.js'
import { DEFAULT_LOCALE, resolveTemplate, interpolate } from './templates.js'
import { readUserLocale } from './locales.js'
import { PublicSiteConfigService } from '../../site/public-config-service.js'

// Unified emit entry (P1). Producers call emitNotification inside their own
// business transaction; the event row is inserted with an idempotency key so
// replays never double-send. Recipients come exclusively from trusted
// server-side business data — no client may name another user as recipient.
// P1 wires no legacy producer to this path; it is the tested unified entry
// the P4 switch will adopt.

export type RecipientSpec =
  | { type: 'user'; userId: string }
  | { type: 'admins' }
  | { type: 'all_users' }

export interface EmitInput {
  eventKey: string
  idempotencyKey: string
  payload: Record<string, unknown>
  recipients: readonly RecipientSpec[]
  occurredAt?: number
  locale?: string
}

export interface EmitResult {
  eventId: string
  /** false when the idempotency key already existed (replay). */
  created: boolean
  notificationIds: string[]
  deliveryIds: string[]
}

type UserRow = { id: string; role: string; enabled: number; deleted_at: string | null }

async function resolveRecipients(db: D1Database, event: NotificationEventDefinition, specs: readonly RecipientSpec[]) {
  const resolved = new Map<string, UserRow>()
  for (const spec of specs) {
    if (spec.type === 'user') {
      const user = await db.prepare('SELECT id, role, enabled, deleted_at FROM users WHERE id=?')
        .bind(spec.userId).first<UserRow>()
      if (user) resolved.set(user.id, user)
      continue
    }
    const roleFilter = spec.type === 'admins' ? "role='admin'" : '1=1'
    const { results } = await db.prepare(`SELECT id, role, enabled, deleted_at FROM users
      WHERE ${roleFilter} AND enabled=1 AND deleted_at IS NULL`).all<UserRow>()
    for (const user of results) resolved.set(user.id, user)
  }
  return [...resolved.values()].filter(user => user.enabled === 1 && user.deleted_at === null && audienceAllows(event, user))
}

function audienceAllows(event: NotificationEventDefinition, user: UserRow): boolean {
  if (event.audience === 'all') return true
  if (event.audience === 'admin') return user.role === 'admin'
  return true
}

function channelMaxAttempts(config: string): number {
  try {
    const parsed = JSON.parse(config) as { maxAttempts?: unknown }
    return typeof parsed.maxAttempts === 'number' && Number.isInteger(parsed.maxAttempts) && parsed.maxAttempts >= 1
      ? parsed.maxAttempts : 5
  } catch {
    return 5
  }
}

async function readSiteName(db: D1Database): Promise<string> {
  try {
    const brand = await new PublicSiteConfigService(db).mailBrand()
    return brand.siteName
  } catch {
    return 'SubPanel'
  }
}

export async function emitNotification(env: Env, input: EmitInput): Promise<EmitResult> {
  const db = env.DB
  const event = getNotificationEvent(input.eventKey)
  if (!event) throw new Error(`UNKNOWN_NOTIFICATION_EVENT: ${input.eventKey}`)
  const parsed = event.payloadSchema.safeParse(input.payload)
  if (!parsed.success) throw new Error(`INVALID_NOTIFICATION_PAYLOAD: ${event.id}`)
  let occurredAt = input.occurredAt ?? Date.now()
  let eventId: string = crypto.randomUUID()
  const inserted = await db.prepare(`INSERT INTO notification_events (id, event_key, idempotency_key, payload, occurred_at, created_at)
    VALUES (?,?,?,?,?,?) ON CONFLICT(idempotency_key) DO NOTHING`)
    .bind(eventId, event.id, input.idempotencyKey, JSON.stringify(parsed.data), occurredAt, occurredAt).run()
  if (!inserted.meta.changes) {
    const existing = await db.prepare('SELECT id,event_key,payload,occurred_at FROM notification_events WHERE idempotency_key=?')
      .bind(input.idempotencyKey).first<{ id: string, event_key: string, payload: string, occurred_at: number }>()
    if (!existing || existing.event_key !== event.id || existing.payload !== JSON.stringify(parsed.data)) {
      throw new Error('NOTIFICATION_IDEMPOTENCY_CONFLICT')
    }
    eventId = existing.id
    occurredAt = existing.occurred_at
  }

  const recipients = await resolveRecipients(db, event, input.recipients)
  const payload: Record<string, unknown> = { time: new Date(occurredAt).toISOString(), ...(parsed.data as Record<string, unknown>) }
  if (event.variables.includes('siteName')) {
    // Templates migrated from mail_templates may reference {{siteName}}; the
    // value comes from the site configuration, never from client input.
    payload.siteName = await readSiteName(db)
  }
  for (const recipient of recipients) {
    // Per-recipient locale: producer override first, then the user's stored
    // notification locale, then the default.
    const locale = input.locale ?? (await readUserLocale(db, recipient.id)) ?? DEFAULT_LOCALE
    const main = await resolveTemplate(db, event.id, '*', locale)
    const title = main?.subject ? interpolate(main.subject, payload) : (main ? interpolate(main.body, payload).split('\n')[0] : event.title)
    const body = main ? interpolate(main.body, payload) : ''
    const notificationId = crypto.randomUUID()
    const writes = [db.prepare(`INSERT INTO notifications (id, event_id, recipient_id, title, body, created_at)
      VALUES (?,?,?,?,?,?) ON CONFLICT(event_id, recipient_id) DO NOTHING`)
      .bind(notificationId, eventId, recipient.id, title, body, occurredAt)]
    for (const channelId of event.supportedChannels) {
      const channel = await readChannel(db, channelId)
      // In-app delivery has no channel switch; external channels keep theirs.
      if (channelId !== 'inapp' && (!channel || !channel.enabled)) continue
      const decision = await resolvePolicy(db, event, channelId, recipient.id)
      if (!decision.deliver) continue
      const provider = getChannelProvider(channelId)
      if (!provider) continue
      const address = await provider.resolveRecipient(env, recipient.id, JSON.parse(channel?.config || '{}'))
      if (channelId !== 'inapp' && !address) continue
      const template = await resolveTemplate(db, event.id, channelId, locale)
      if (!template) continue
      // A concurrent retry may have won the notification insert. Resolve
      // its actual ID in this batch and never reset a claimed or sent task.
      writes.push(db.prepare(`INSERT INTO notification_deliveries
        (id, notification_id, channel_id, status, attempts, max_attempts, next_attempt_at, template_id, template_version, locale, created_at, updated_at)
        SELECT ?,id,?,'queued',0,?,?,?,?,?,?,? FROM notifications WHERE event_id=? AND recipient_id=?
        ON CONFLICT(notification_id, channel_id) DO NOTHING`)
        .bind(crypto.randomUUID(), channelId, channelMaxAttempts(channel?.config ?? '{}'), occurredAt,
          template.templateId, template.version, locale, occurredAt, occurredAt, eventId, recipient.id))
    }
    await db.batch(writes)
  }
  const { results } = await db.prepare(`SELECT n.id, d.id AS delivery FROM notifications n
    LEFT JOIN notification_deliveries d ON d.notification_id=n.id WHERE n.event_id=? ORDER BY n.rowid,d.rowid`)
    .bind(eventId).all<{ id: string, delivery: string | null }>()
  return {
    eventId, created: !!inserted.meta.changes,
    notificationIds: [...new Set(results.map(row => row.id))],
    deliveryIds: results.flatMap(row => row.delivery ? [row.delivery] : []),
  }
}
